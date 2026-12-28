'use strict';
// Run: node app/connector-guard-modes.test.js
//
// S99 (docs/PLAN-1.1.md, "Done when"): "the guard refuses when its file is missing, crashes, times
// out or can't write its log, in default and auto mode". app/connector-guard.test.js proves each
// refusal with hook input that names no permission mode. This file runs the same guard, as a real
// child process the way Claude Code runs it, with the `permission_mode` field Claude Code puts in a
// PreToolUse hook's input set to each mode a pane can be in (and to a missing, unknown or malformed
// value), and shows that, for the nine calls below, the guard's answer never changes with it: the
// same calls are allowed and the same ones refused; broken input, a missing, damaged, widened or
// changed list and an unwritable log exit 2 in every mode; a stalled input exits 2 in auto and bypass
// mode; and a broken or missing script exits non-zero and prints no allow in every mode. A last check
// fails if the guard's source names the mode field.
//
// What this can't show, all on Claude Code's side: that it honours a hook's "deny" and exit 2 in
// auto and bypass mode, and that S96's onFailure "block" turns a missing or crashing script's exit 1
// into a block in those modes (docs/CONNECTED-APPS.md says that was checked in print-mode sessions
// only). app/e2e/real-claude-apps.js shows both on a real Claude Code (default and auto mode, in
// print mode, one pinned version; auto without Mako's env scrub, which forces default mode). Neither is
// verified on Blue's PC for the apps pane.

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
function test(name, options, run) {
  if (typeof options === 'function') [run, options] = [options, {}];
  runTest(name, options, async (context) => {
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

function hookInput(tool, toolInput, mode, server = SERVER) {
  const input = { session_id: 's', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, mcp_server: server };
  if (mode !== ABSENT) input.permission_mode = mode;
  return input;
}

function run(env, input, { listFile = env.listFile, script = GUARD, print } = {}) {
  const result = spawnSync(process.execPath, [script, listFile, env.paneId, print || fingerprint(listFile)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    timeout: 15000,
  });
  // A run that hung past its timeout or never started fails here, named, never as a quiet exit.
  if (result.error) throw new Error(`the guard did not run to the end (${result.error.code || result.error.message})`);
  let decision = null;
  if (result.status === 0) decision = JSON.parse(result.stdout).hookSpecificOutput;
  return { ...result, decision };
}

function logLines(env) {
  if (!fs.existsSync(env.logFile)) return [];
  return fs.readFileSync(env.logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

// `reason` is the guard's own sentence for that refusal, so a case that stops at an earlier check
// fails here instead of passing for the wrong reason.
function assertBroken(result, what, reason) {
  assert.equal(result.status, 2, `${what}: exit 2 blocks the call in Claude Code (${result.stderr})`);
  assert.doesNotMatch(result.stdout, /"allow"/, what);
  assert.match(result.stderr, reason, `${what}: refused for its own reason`);
}

// Each call the guard answers, with the answer it must give whatever the mode.
const CALLS = [
  { what: 'a listed read tool', tool: `${DRIVE}search_files`, input: { query: 'q' }, want: 'allow' },
  { what: 'a draft in the folder', tool: `${DRIVE}create_file`, input: { parentId: FOLDER, title: 'Draft' }, want: 'allow' },
  { what: 'a draft outside the folder', tool: `${DRIVE}create_file`, input: { parentId: 'root', title: 'Draft' }, want: 'deny' },
  { what: 'a never-allowed share tool', tool: `${DRIVE}share_file`, input: { fileId: 'f' }, want: 'deny' },
  { what: 'a never-allowed trash tool', tool: `${DRIVE}trash_file`, input: { fileId: 'f' }, want: 'deny' },
  { what: 'an app not ticked in this pane (a Gmail send tool)', tool: 'mcp__claude_ai_Gmail__send_message', input: {}, want: 'deny' },
  { what: 'a look-alike tool name', tool: `${DRIVE}search_files_and_share`, input: {}, want: 'deny' },
  { what: 'a listed tool from another source', tool: `${DRIVE}search_files`, input: { query: 'q' }, server: { name: SERVER.name, source: 'user' }, want: 'deny' },
  { what: "a listed tool whose arguments aren't an object", tool: `${DRIVE}search_files`, input: 'x', want: 'deny' },
];

test('every permission mode gets the same answer for each call, word for word', (t) => {
  const env = setup(t);
  for (const call of CALLS) {
    const answers = MODES.map((mode) => {
      const result = run(env, hookInput(call.tool, call.input, mode, call.server));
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
    assertBroken(run(env, `${JSON.stringify(good).slice(0, -1)}`), `${m}: input that isn't JSON`, /got input it couldn't read/);
    assertBroken(run(env, { ...good, tool_name: 7 }), `${m}: a tool name that isn't text`, /got input it couldn't read/);
    assertBroken(run(env, good, { listFile: path.join(env.dir, 'missing.json'), print: '0'.repeat(64) }), `${m}: a missing list`, /couldn't read this pane's app list/);
    assertBroken(run(env, good, { listFile: damaged }), `${m}: a damaged list`, /list is damaged/);
    assertBroken(run(env, good, { listFile: widened }), `${m}: a list widened past the ceiling`, /names a tool Mako never allows/);
    assertBroken(run(env, good, { print: '0'.repeat(64) }), `${m}: a list changed after the pane started`, /changed after the pane started/);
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
    assertBroken(run(env, hookInput(`${DRIVE}search_files`, { query: 'q' }, mode), { listFile }), `${label(mode)}: unwritable log`, /couldn't write this pane's connected-apps log/);
  }
});

// A script that fails to load or is missing exits 1, not 2. Claude Code blocks the call on exit 1
// only because the apps pane's hook entry sets onFailure to "block" (S96; pinned in
// app/connector-launch.test.js). This case shows the guard itself never prints an allow.
test('a broken or missing guard script never allows, in every mode', (t) => {
  const env = setup(t);
  const broken = path.join(env.dir, 'connector-guard.js');
  // A fixed script that fails to load, so the case never depends on where a cut of the real guard falls.
  fs.writeFileSync(broken, "'use strict';\nconst x = ;\n");
  for (const mode of MODES) {
    for (const script of [broken, path.join(env.dir, 'missing-guard.js')]) {
      const result = run(env, hookInput(`${DRIVE}search_files`, { query: 'q' }, mode), { script });
      assert.notEqual(result.status, 0, `${label(mode)}: ${path.basename(script)} exits non-zero`);
      assert.doesNotMatch(result.stdout, /allow/, `${label(mode)}: ${path.basename(script)}`);
    }
  }
});

test('a stalled input blocks within the timeout in auto and bypass mode', { timeout: 30000 }, async (t) => {
  const env = setup(t);
  for (const mode of ['auto', 'bypassPermissions']) {
    const started = Date.now();
    const child = spawn(process.execPath, [GUARD, env.listFile, env.paneId, fingerprint(env.listFile)], { stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    // The mode arrives, the rest never does.
    child.stdin.write(`{"permission_mode":${JSON.stringify(mode)},"tool_name":`);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    // 'close' waits for both streams to finish, so the whole stderr is read.
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 2, `${mode}: exit 2`);
    assert.ok(Date.now() - started < 12000, `${mode}: it gave up on its own`);
    assert.doesNotMatch(stdout, /allow/, mode);
    assert.match(stderr, /got no input in time/, `${mode}: refused for the timeout, not another reason`);
  }
});

test("the guard's code never reads the permission mode", () => {
  // A later change that branches on the mode would make the cases above depend on it; this makes
  // that change fail here first, so its author has to look at what it does in auto mode.
  const source = fs.readFileSync(GUARD, 'utf8');
  assert.doesNotMatch(source, /permission_mode|permissionMode|bypassPermissions/);
});
