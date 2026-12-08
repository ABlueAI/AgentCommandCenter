'use strict';
// Run: node app/composer/stand-in-server.test.js
//
// S75: the stand-in dispatch server answers each of the eight tools over stdio with fixture data.
// The test starts it as a real child process (node app/composer/stand-in-server.js) and talks to
// it with the MCP SDK's own client, so it checks what a caller (S81's brain tab, S85's replay)
// will see: exactly eight tools, each with its strict input schema; every answer validates against
// the contract; a pane waiting on Blue is refused with thread_not_sendable; a malformed call is a
// visible tool error, never a silent default.

const fs = require('fs');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const c = require('./contracts');
const { SERVER_NAME, WAITING_PANE } = require('./stand-in-server');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const valid = require(path.join(__dirname, 'fixtures', 'valid.json'));
const SERVER = path.join(__dirname, 'stand-in-server.js');

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function main() {
  process.stdout.write('\nThe stand-in server stays on stdio\n');
  const source = fs.readFileSync(SERVER, 'utf8');
  const requires = [...source.matchAll(/(?:require|import)\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
  assert(!/\bimport\s+[^(]/.test(source) && !/require\(\s*[^'"`\s]/.test(source), 'every module it loads is a literal require (none computed)');
  assert(requires.includes('@modelcontextprotocol/sdk/server/stdio.js'), 'it uses the SDK\'s stdio transport');
  assert(!requires.some((r) => /^(node:)?(net|http|https|http2|dgram|child_process)$/.test(r) || /streamableHttp|sse|express|hono/i.test(r)),
    `it requires no network, HTTP or process module (${requires.join(', ')})`);

  const stderr = [];
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], stderr: 'pipe' });
  if (transport.stderr) transport.stderr.on('data', (d) => stderr.push(String(d)));
  const client = new Client({ name: 'stand-in-test', version: '1' });
  try {
    await withTimeout(client.connect(transport), 15000, 'connect');
    assert(client.getServerVersion().name === SERVER_NAME, `the server names itself ${SERVER_NAME}`);

    process.stdout.write('\nIt lists exactly the eight tools, each strict\n');
    const { tools } = await withTimeout(client.listTools(), 10000, 'listTools');
    assert(JSON.stringify(tools.map((t) => t.name)) === JSON.stringify(c.TOOL_NAMES), `tools listed: ${tools.map((t) => t.name).join(', ')}`);
    for (const t of tools) {
      assert(t.inputSchema && t.inputSchema.additionalProperties === false, `${t.name}: input schema refuses unknown fields`);
      assert(t.outputSchema && t.outputSchema.type === 'object', `${t.name}: has an output schema`);
    }

    process.stdout.write('\nIt answers each tool with fixture data\n');
    for (const name of c.TOOL_NAMES) {
      const res = await withTimeout(client.callTool({ name, arguments: valid.tools[name].input }), 10000, name);
      const parsed = c.TOOLS[name].output.safeParse(res.structuredContent);
      assert(!res.isError && parsed.success, `${name}: answers, and the answer fits its contract${parsed.success ? '' : ': ' + c.describeIssues(parsed.error)}`);
    }
    let res = await withTimeout(client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-7' } }), 10000, 'callTool');
    assert(res.structuredContent.pane_id === 'pane-7', 'it echoes the pane id it was asked about');
    res = await withTimeout(client.callTool({ name: 'wait', arguments: { pane_ids: ['pane-3', 'pane-4'], timeout_seconds: 5 } }), 10000, 'callTool');
    assert(res.structuredContent.statuses.map((s) => s.pane_id).join(',') === 'pane-3,pane-4', 'wait answers one status per pane asked about');
    res = await withTimeout(client.callTool({ name: 'interrupt', arguments: { pane_id: 'pane-2' } }), 10000, 'callTool');
    assert(res.structuredContent.sent === 'esc', 'interrupt answers Esc');

    process.stdout.write('\nA pane waiting on Blue is refused by code\n');
    res = await withTimeout(client.callTool({ name: 'send_brief', arguments: { ...valid.tools.send_brief.input, pane_id: WAITING_PANE } }), 10000, 'callTool');
    const refusal = c.refusalFromResult(res);
    assert(res.isError === true && refusal && refusal.code === 'thread_not_sendable', 'send_brief to a pane waiting on Blue: thread_not_sendable');
    assert(c.schemas.Refusal.safeParse(refusal).success && !res.structuredContent, 'the refusal fits the Refusal contract and carries no answer');
    res = await withTimeout(client.callTool({ name: 'read_status', arguments: { pane_id: WAITING_PANE } }), 10000, 'callTool');
    assert(res.structuredContent.state === 'needs_you', 'that pane\'s status is needs_you');

    process.stdout.write('\nA malformed call is a visible error\n');
    for (const [label, name, args] of [
      ['an unknown field', 'start_pane', { ...valid.tools.start_pane.input, as_pane: 'pane-9' }],
      ['a short brief', 'send_brief', { ...valid.tools.send_brief.input, brief: 'Fix it.' }],
      ['a path outside the repository', 'propose_plan', { ...valid.tools.propose_plan.input, lanes: [{ ...valid.tools.propose_plan.input.lanes[0], files: ['../x'] }] }],
      ['no arguments', 'read_receipt', {}],
    ]) {
      res = await withTimeout(client.callTool({ name, arguments: args }), 10000, `${name} with ${label}`);
      const text = (res.content && res.content[0] && res.content[0].text) || '';
      assert(res.isError === true && /validation error/i.test(text) && !res.structuredContent && c.refusalFromResult(res) === null,
        `${name} with ${label}: tool error, no answer`);
    }
    res = await withTimeout(client.callTool({ name: 'kill_pane', arguments: { pane_id: 'pane-1' } }), 10000, 'callTool');
    const notFound = (res.content && res.content[0] && res.content[0].text) || '';
    assert(res.isError === true && /not found/.test(notFound), 'a tool that does not exist (kill_pane) is a tool error');
  } catch (err) {
    assert(false, `stand-in session failed: ${err.message}${stderr.length ? ' (stderr: ' + stderr.join('').trim() + ')' : ''}`);
  } finally {
    // Best effort: the assertions above already decided the result; a failed close is only reported.
    await withTimeout(client.close(), 5000, 'close').catch((e) => process.stderr.write(`  (close failed: ${e.message})\n`));
  }
  assert(/ready on stdio/.test(stderr.join('')), 'the server says it is ready on stderr, never on stdout');

  process.stdout.write(`\ncomposer-stand-in-server: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`  x FAIL: ${err.stack || err}\n`);
  process.exit(1);
});
