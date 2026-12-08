'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
after(() => process.stdout.write(`fence-refusal-log: ${passed} passed, ${failed} failed\n`));

test('the deployed hook records only the tool and refusal tag', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-fence-log-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const hook = path.join(tmp, 'fence-write.js');
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'hooks', 'fence-write.js'), hook);
  const diagnostics = fs.mkdtempSync(path.join(tmp, 'events-'));
  const cwd = fs.mkdtempSync(path.join(tmp, 'cwd-'));
  const env = {
    ...process.env,
    BLUE_HELM_FENCE_LOG_DIR: diagnostics,
    BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'https://example.com',
  };
  const run = (tool_name, tool_input, hookEnv = env) => spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd, tool_name, tool_input, hook_event_name: 'PreToolUse' }),
    env: hookEnv, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(run('WebSearch', { query: 'synthetic query' }).status, 0);
  assert.equal(run('WebFetch', { url: 'https://example.com/' }).status, 0);
  assert.deepEqual(fs.readdirSync(diagnostics), []);

  const fetch = run('WebFetch', { url: 'https://example.org/synthetic-url', prompt: 'synthetic prompt' });
  assert.equal(fetch.status, 2);
  assert.match(fetch.stderr, /\[fence-webfetch-denied\]/);
  const read = run('Read', { file_path: path.join(tmp, 'synthetic-file') });
  assert.equal(read.status, 2);
  assert.match(read.stderr, /\[fence-outside-sandbox\]/);
  const unknown = run('synthetic-unknown-tool', {});
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /\[fence-tool-not-allowed\]/);

  const events = fs.readdirSync(diagnostics);
  assert.deepEqual(events.map((name) => name.slice(37)).sort(), [
    'Read_fence-outside-sandbox', 'UnknownTool_fence-tool-not-allowed', 'WebFetch_fence-webfetch-denied',
  ]);
  for (const event of events) assert.equal(fs.statSync(path.join(diagnostics, event)).size, 0);

  const noDirectory = run('WebFetch', { url: 'https://example.org/synthetic-url' }, {
    ...env, BLUE_HELM_FENCE_LOG_DIR: path.join(tmp, 'missing'),
  });
  assert.equal(noDirectory.status, 2);
  assert.match(noDirectory.stderr, /\[fence-webfetch-denied\]/);
  assert.match(noDirectory.stderr, /\[fence-log-write-failed\]/);
  assert.doesNotMatch(noDirectory.stderr, /synthetic|missing/);
});

const { openFenceRefusalLog, TOOLS, TAGS } = require('./fence-refusal-log');
const hookSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'hooks', 'fence-write.js'), 'utf8');

test("main's tool and tag lists are exactly the ones the hook can write", () => {
  // fence-log-write-failed is the hook's own stderr note when it cannot write a marker; it is never a marker.
  const hookTags = new Set([...hookSource.matchAll(/\[(fence-[a-z-]+)\]/g)].map((m) => m[1]));
  hookTags.delete('fence-log-write-failed');
  assert.ok(hookTags.size >= 12, 'the hook still names its refusal tags (' + hookTags.size + ')');
  assert.deepEqual([...TAGS].sort(), [...hookTags].sort());

  const literal = (name) => {
    const match = new RegExp('const ' + name + " = '([^']+)';").exec(hookSource);
    assert.ok(match, 'the hook declares ' + name);
    return match[1];
  };
  const allowed = /const HOOK_ALLOWED_TOOLS = \[([^\]]+)\];/.exec(hookSource);
  assert.ok(allowed, 'the hook declares HOOK_ALLOWED_TOOLS');
  assert.match(hookSource, /const LOG_TOOLS = new Set\(\[\.\.\.HOOK_ALLOWED_TOOLS, PAGE_NAVIGATE_TOOL, PAGE_SNAPSHOT_TOOL\]\);/);
  assert.match(hookSource, /let requestTool = 'UnknownTool';/);
  const hookTools = [...allowed[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    .concat(literal('PAGE_NAVIGATE_TOOL'), literal('PAGE_SNAPSHOT_TOOL'), 'UnknownTool');
  assert.deepEqual([...TOOLS].sort(), hookTools.sort());
});

test('main logs each marker once, reports unrecognized ones without their name, and cleans up', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-fence-main-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const lines = [];
  const diagnostics = openFenceRefusalLog(tmp, (line) => lines.push(line));
  t.after(() => diagnostics.close());

  const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(diagnostics.commandPrefix);
  assert.ok(encoded, 'the prefix carries the directory as base64 only');
  assert.ok(diagnostics.commandPrefix.startsWith('$env:BLUE_HELM_FENCE_LOG_DIR = '));
  const directory = Buffer.from(encoded[1], 'base64').toString('utf8');
  assert.equal(path.dirname(directory), tmp);

  const uuid = '01234567-89ab-cdef-0123-456789abcdef';
  for (const name of [
    uuid + '_WebFetch_fence-webfetch-denied',
    uuid.replace('0', '1') + '_Bash_fence-webfetch-denied',
    uuid.replace('0', '2') + '_Read_fence-synthetic-tag',
    'no-uuid_Read_fence-outside-sandbox',
  ]) fs.writeFileSync(path.join(directory, name), '');
  diagnostics.drain();
  assert.deepEqual(lines.sort(), [
    'Web Scout fence: WebFetch [fence-webfetch-denied]',
    'Web Scout fence: unrecognized refusal diagnostic [fence-log-unrecognized]',
    'Web Scout fence: unrecognized refusal diagnostic [fence-log-unrecognized]',
    'Web Scout fence: unrecognized refusal diagnostic [fence-log-unrecognized]',
  ]);
  assert.ok(lines.every((line) => !/synthetic|no-uuid|Bash/.test(line)), 'no marker name reaches Logs');
  assert.deepEqual(fs.readdirSync(directory), [], 'every marker is removed once logged');

  lines.length = 0;
  fs.writeFileSync(path.join(directory, uuid + '_Read_fence-outside-sandbox'), '');
  diagnostics.close();
  assert.deepEqual(lines, ['Web Scout fence: Read [fence-outside-sandbox]'], 'close drains a pending marker');
  assert.equal(fs.existsSync(directory), false, 'close removes the directory');
});

test('a diagnostics directory that disappears is reported once, not on every drain', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-fence-gone-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const lines = [];
  const diagnostics = openFenceRefusalLog(tmp, (line) => lines.push(line));
  const directory = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(diagnostics.commandPrefix)[1], 'base64').toString('utf8');
  fs.rmSync(directory, { recursive: true, force: true });
  diagnostics.drain();
  diagnostics.drain();
  diagnostics.close();
  assert.deepEqual(lines, ['Web Scout fence: could not read refusal diagnostics [fence-log-read-failed]']);
});

test("main's Web Scout launch goes on without diagnostics when they cannot start, and says so", () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = main.indexOf('let webScoutFenceLog;');
  const end = main.indexOf('// Resolve a launch spec', start);
  assert.ok(start >= 0 && end > start, 'main declares the Web Scout diagnostics prefix');
  const logs = [];
  const prefix = require('node:vm').runInNewContext(main.slice(start, end) + '\nwebScoutFenceLogPrefix;', {
    app: { getPath: () => path.join(os.tmpdir(), 'synthetic-missing-temp') },
    openFenceRefusalLog: () => { throw Object.assign(new Error('synthetic'), { code: 'ENOENT' }); },
    sendMainLog: (line, kind) => logs.push([line, kind]),
  });
  assert.equal(prefix(), '', 'no prefix, so the launch command is the plain one');
  assert.deepEqual(logs, [['Web Scout fence: could not start refusal diagnostics [fence-log-setup-failed]', 'error']]);
});
