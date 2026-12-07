'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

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
