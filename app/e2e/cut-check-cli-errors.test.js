'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { oneLine, parseArgs } = require('./cut-checks');

test('the cut-check CLI trims selected IDs and refuses missing artifact values', () => {
  assert.deepEqual(parseArgs(['--only', ' first, ,second, ']).only, ['first', 'second']);
  for (const value of [undefined, '', '--list']) {
    assert.throws(() => parseArgs(['--artifacts', value]), /--artifacts needs a value/);
  }
});

test('runner errors emit at most the first 300 characters of the first line', () => {
  assert.equal(oneLine(new Error('fixture failed\r\nsecond line')), 'fixture failed');
  assert.equal(oneLine('x'.repeat(301) + '\nsecond line'), 'x'.repeat(300));
});

test('an unknown cut-check scenario exits before launching a scenario', () => {
  const result = spawnSync(process.execPath, [
    require.resolve('./cut-checks'), '--only', 'unknown-fixture-scenario',
  ], { encoding: 'utf8', timeout: 10000, env: {} });
  assert.ifError(result.error);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^cut-checks: unknown scenario\(s\): unknown-fixture-scenario/);
});

test('the test-only Claude stub refuses to start without its log destination', () => {
  const result = spawnSync(process.execPath, [
    require.resolve('./stubs/claude-stub'),
  ], { encoding: 'utf8', timeout: 10000, env: {} });
  assert.ifError(result.error);
  assert.equal(result.status, 3);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /MAKO_E2E_CLAUDE_LOG is not set/);
});
