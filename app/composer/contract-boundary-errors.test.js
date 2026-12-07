'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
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
after(() => process.stdout.write(`contract-boundary-errors: ${passed} passed, ${failed} failed\n`));
const vm = require('node:vm');
const contracts = require('./contracts');
const { refusal } = require('./fixtures/valid.json');

test('only a single text block containing a refusal is interpreted as an MCP refusal', () => {
  const text = { type: 'text', text: JSON.stringify({ refusal }) };
  for (const content of [[], [null], [{ ...text, type: 'image' }], [{ type: 'text', text: 17 }], [text, text]]) {
    assert.equal(contracts.refusalFromResult({ isError: true, content }), null);
  }
  for (const json of ['null', '4', '[]', '{}', '{"refusal":null}']) {
    assert.equal(contracts.refusalFromResult({ isError: true, content: [{ type: 'text', text: json }] }), null);
  }
  assert.deepEqual(contracts.refusalFromResult({ isError: true, content: [text] }), refusal);
});

test('adapter declaration reports missing and unexpected methods together', () => {
  const adapter = Object.fromEntries(contracts.ADAPTER_METHODS.map((name) => [name, () => {}]));
  adapter.resume = false;
  adapter.extra = () => {};
  assert.throws(() => contracts.assertAdapter(adapter, 'fixture adapter'), {
    name: 'TypeError', message: /fixture adapter.*missing resume.*unexpected extra/,
  });
});

const filename = require.resolve('./stand-in-server');
const source = readFileSync(filename, 'utf8');
const realRequire = createRequire(filename);

for (const [label, readFixture, message] of [
  ['missing', () => { throw new Error('fixture read failed'); }, /fixture read failed/],
  ['invalid JSON', () => '{', /JSON|property name|end of input/i],
]) {
  test('stand-in startup refuses ' + label + ' fixtures before constructing a server', () => {
    const module = { exports: {} };
    const attempted = [];
    vm.runInNewContext(source, {
      __dirname, module,
      require(name) {
        if (name === 'fs') return {
          readFileSync(file, encoding) { attempted.push([file, encoding]); return readFixture(); },
        };
        if (name === '@modelcontextprotocol/sdk/server/mcp.js') return {
          McpServer: class { constructor() { assert.fail('An invalid fixture reached server construction'); } },
        };
        return realRequire(name);
      },
    }, { filename });
    assert.throws(() => module.exports.createStandInServer(), (error) => {
      assert.match(error.message, /cannot read the stand-in fixtures .*valid\.json/);
      assert.match(error.message, message);
      return true;
    });
    assert.equal(attempted.length, 1);
    assert.match(attempted[0][0], /[\\/]fixtures[\\/]valid\.json$/);
    assert.equal(attempted[0][1], 'utf8');
  });
}
