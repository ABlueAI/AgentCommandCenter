'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
// A skipped case never runs its body, so it counts as neither passed nor failed.
let passed = 0;
let failed = 0;
function test(name, options, run) {
  if (typeof options === 'function') { run = options; options = {}; }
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
after(() => process.stdout.write(`cut-check-cli-errors: ${passed} passed, ${failed} failed\n`));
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
