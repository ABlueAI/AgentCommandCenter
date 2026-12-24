'use strict';
// Run: node app/connector-guard-modes.test.js
//
// S99 (docs/PLAN-1.1.md, "Done when"): "the guard refuses when its file is missing, crashes, times
// out or can't write its log, in default and auto mode". app/connector-guard.test.js proves each
// refusal with hook input that names no permission mode. This file runs the same guard, as a real
// child process the way Claude Code runs it, with the `permission_mode` field Claude Code puts in a
// PreToolUse hook's input set to each mode a pane can be in (and to a missing, unknown or malformed
// value), and shows that the guard's answer never changes with it: the same tools are allowed, the
// same ones refused, and broken input, a changed list, an unwritable log, a stalled input and a
// broken or missing script block the call in every mode.
//
// What this can't show: that Claude Code itself honours a hook's "deny" and a hook's exit 2 in auto
// and bypass mode. That is Claude Code's side (its hooks documentation says a PreToolUse deny holds
// in every permission mode; not verified on Blue's PC for the apps pane).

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
after(() => process.stdout.write(`connector-guard-modes: ${passed} passed, ${failed} failed\n`));

const GUARD = path.join(__dirname, '..', 'scripts', 'hooks', 'connector-guard.js');
const DRIVE = 'mcp__claude_ai_Google_Drive__';
const FOLDER = '1AbCdEfGhIjKlMnOp';
const SERVER = { name: 'claude.ai Google Drive', source: 'claudeai' };

// Claude Code's permission modes, plus the values a damaged or future input could carry. ABSENT
// leaves the field out, as app/connector-guard.test.js does.
const ABSENT = Symbol('no permission_mode');
const MODES = ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'Auto', 'yolo', '', null, 7, ABSENT];
const label = (mode) => (mode === ABSENT ? '(no mode)' : JSON.stringify(mode));

function setup(t, { paneId = 'pane-1' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-guard-modes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'logs', `${paneId}.log`);
  const listFile = path.join(dir, `${paneId}.json`);
  const list = buildPaneList({ apps: ['google-drive'], driveFolderId: FOLDER, paneId, logFile });
  fs.writeFileSync(listFile, JSON.stringify(list));
  return { dir, listFile, logFile, paneId, list };
}

function fingerprint(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function hookInput(tool, toolInput, mode) {
  const input = { session_id: 's', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, mcp_server: SERVER };
  if (mode !== ABSENT) input.permission_mode = mode;
  return input;
}

function run(env, input, { listFile = env.listFile, script = GUARD, print } = {}) {
  const result = spawnSync(process.execPath, [script, listFile, env.paneId, print || fingerprint(listFile)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    timeout: 15000,
  });
  let decision = null;
  if (result.status === 0) decision = JSON.parse(result.stdout).hookSpecificOutput;
  return { ...result, decision };
}

function logLines(env) {
  if (!fs.existsSync(env.logFile)) return [];
  return fs.readFileSync(env.logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function assertBroken(result, what) {
  assert.equal(result.status, 2, `${what}: exit 2 blocks the call in Claude Code (${result.stderr})`);
  assert.doesNotMatch(result.stdout, /"allow"/, what);
}

// Each call the guard answers, with the answer it must give whatever the mode.
const CALLS = [
  { what: 'a listed read tool', tool: `${DRIVE}search_files`, input: { query: 'q' }, want: 'allow' },
  { what: 'a draft in the folder', tool: `${DRIVE}create_file`, input: { parentId: FOLDER, title: 'Draft' }, want: 'allow' },
  { what: 'a draft outside the folder', tool: `${DRIVE}create_file`, input: { parentId: 'root', title: 'Draft' }, want: 'deny' },
  { what: 'a never-allowed share tool', tool: `${DRIVE}share_file`, input: { fileId: 'f' }, want: 'deny' },
  { what: 'a never-allowed trash tool', tool: `${DRIVE}trash_file`, input: { fileId: 'f' }, want: 'deny' },
  { what: 'an unlisted app', tool: 'mcp__claude_ai_Gmail__send_message', input: {}, want: 'deny' },
  { what: 'a look-alike tool name', tool: `${DRIVE}search_files_and_share`, input: {}, want: 'deny' },
];

test('every permission mode gets the same answer for each call, word for word', (t) => {
  const env = setup(t);
  for (const call of CALLS) {
    const answers = MODES.map((mode) => {
      const result = run(env, hookInput(call.tool, call.input, mode));
      assert.equal(result.status, 0, `${call.what}, ${label(mode)}: ${result.stderr}`);
      assert.equal(result.decision.permissionDecision, call.want, `${call.what}, ${label(mode)}`);
      return result.stdout;
    });
    assert.ok(answers.every((answer) => answer === answers[0]), `${call.what}: the answer is the same in every mode`);
  }
  // Every call was logged, in every mode, with the same result it was given.
  const lines = logLines(env);
  assert.equal(lines.length, CALLS.length * MODES.length);
  const wanted = CALLS.flatMap((call) => MODES.map(() => (call.want === 'allow' ? 'allowed' : 'refused')));
  assert.deepEqual(lines.map((line) => line.result), wanted);
  assert.ok(lines.every((line) => !('mode' in line) && !('permission_mode' in line)), 'the log has no mode field to differ by');
});

test('broken input, and a missing, damaged, widened or changed list block the call in every mode', (t) => {
  const env = setup(t);
  const damaged = path.join(env.dir, 'damaged.json');
  fs.writeFileSync(damaged, '{"v":');
  const widened = path.join(env.dir, 'widened.json');
  const wide = JSON.parse(JSON.stringify(env.list));
  wide.apps[0].tools.push({ name: `${DRIVE}share_file`, action: 'read', args: [] });
  fs.writeFileSync(widened, JSON.stringify(wide));
  for (const mode of MODES) {
    const good = hookInput(`${DRIVE}search_files`, { query: 'q' }, mode);
    const m = label(mode);
    assertBroken(run(env, `${JSON.stringify(good).slice(0, -1)}`), `${m}: input that isn't JSON`);
    assertBroken(run(env, { ...good, tool_name: 7 }), `${m}: a tool name that isn't text`);
    assertBroken(run(env, good, { listFile: path.join(env.dir, 'missing.json'), print: '0'.repeat(64) }), `${m}: a missing list`);
    assertBroken(run(env, good, { listFile: damaged }), `${m}: a damaged list`);
    assertBroken(run(env, good, { listFile: widened }), `${m}: a list widened past the ceiling`);
    assertBroken(run(env, good, { print: '0'.repeat(64) }), `${m}: a list changed after the pane started`);
  }
  assert.deepEqual(logLines(env), [], 'no blocked call reached the log as allowed');
});

test("a log the guard can't write blocks the call in every mode", (t) => {
  const env = setup(t);
  const blocker = path.join(env.dir, 'not-a-folder');
  fs.writeFileSync(blocker, 'x');
  const listFile = path.join(env.dir, 'unwritable.json');
  fs.writeFileSync(listFile, JSON.stringify({ ...env.list, logFile: path.join(blocker, 'pane-1.log') }));
  for (const mode of MODES) {
    assertBroken(run(env, hookInput(`${DRIVE}search_files`, { query: 'q' }, mode), { listFile }), `${label(mode)}: unwritable log`);
  }
});

test('a broken or missing guard script never allows, in every mode', (t) => {
  const env = setup(t);
  const broken = path.join(env.dir, 'connector-guard.js');
  fs.writeFileSync(broken, fs.readFileSync(GUARD, 'utf8').slice(0, 900));
  for (const mode of MODES) {
    for (const script of [broken, path.join(env.dir, 'missing-guard.js')]) {
      const result = run(env, hookInput(`${DRIVE}search_files`, { query: 'q' }, mode), { script });
      assert.notEqual(result.status, 0, `${label(mode)}: ${path.basename(script)} exits non-zero`);
      assert.doesNotMatch(result.stdout, /allow/, `${label(mode)}: ${path.basename(script)}`);
    }
  }
});

test('a stalled input blocks within the timeout in auto and bypass mode', async (t) => {
  const env = setup(t);
  for (const mode of ['auto', 'bypassPermissions']) {
    const started = Date.now();
    const child = spawn(process.execPath, [GUARD, env.listFile, env.paneId, fingerprint(env.listFile)], { stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    // The mode arrives, the rest never does.
    child.stdin.write(`{"permission_mode":${JSON.stringify(mode)},"tool_name":`);
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 2, `${mode}: exit 2`);
    assert.ok(Date.now() - started < 12000, `${mode}: it gave up on its own`);
    assert.doesNotMatch(stdout, /allow/, mode);
  }
});

test("the guard's code never reads the permission mode", () => {
  // A later change that branches on the mode would make the cases above depend on it; this makes
  // that change fail here first, so its author has to look at what it does in auto mode.
  const source = fs.readFileSync(GUARD, 'utf8');
  assert.doesNotMatch(source, /permission_mode|permissionMode|bypassPermissions/);
});
