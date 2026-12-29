'use strict';
// The Composer's stand-in dispatch server (S75; docs/COMPOSER-CONTRACTS.md "The stand-in server").
//
// Run: node app/composer/stand-in-server.js   (MCP over stdio; nothing else)
//
// A mock of the real dispatch server (S77) for building and testing the brain tab (S81) and the
// replay harness (S85) before S77 exists. It registers the nine dispatch tools with the exact
// schemas in contracts.js and answers each from fixtures/valid.json, echoing the ids it was given.
// It starts nothing, types into nothing, reads no pane and opens no port: stdio only. The app never
// launches it; only tests and builders do.
//
// One pane id is special so callers can see a refusal: "pane-waiting-on-you" is a pane waiting on
// Blue, so send_brief refuses it with thread_not_sendable and read_status shows it as needs_you.
// A refusal comes back as a tool error (isError: true) whose one text block is the JSON
// { "refusal": { "code", "message" } }, checked against the Refusal schema before it is sent; it
// carries no structuredContent, because the SDK's client checks that against the tool's output
// schema even on an error. contracts.refusalFromResult() reads it back.
// Schema errors in a call come back as tool errors from the SDK itself ("Input validation error").

const fs = require('fs');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const contracts = require('./contracts');

const SERVER_NAME = 'mako-dispatch-stand-in';
const WAITING_PANE = 'pane-waiting-on-you';

function loadFixtures() {
  // A missing or broken fixture file throws here, at start-up, naming the file.
  const file = path.join(__dirname, 'fixtures', 'valid.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read the stand-in fixtures ${file}: ${err.message}`);
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function refusal(code) {
  const body = contracts.schemas.Refusal.parse({ code, message: contracts.REFUSAL_CODES[code] });
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ refusal: body }) }],
  };
}

function ok(structured) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

// One answer per tool, from its fixture output with the caller's ids put in.
function makeHandlers(fixtures) {
  const out = (name) => clone(fixtures.tools[name].output);
  const statusFor = (paneId) => {
    const status = { ...out('read_status'), pane_id: paneId };
    if (paneId === WAITING_PANE) {
      status.state = 'needs_you';
      status.reason = 'A permission prompt is waiting for Blue.';
    }
    return status;
  };
  return {
    propose_plan: (args) => ok({
      ...out('propose_plan'),
      task_id: args.task_id,
      agent_count: Math.min(args.lanes.length, contracts.MAX_LANES),
    }),
    start_pane: (args) => ok({ ...out('start_pane'), lane_id: args.lane_id }),
    send_brief: (args) => (args.pane_id === WAITING_PANE
      ? refusal('thread_not_sendable')
      : ok({ ...out('send_brief'), pane_id: args.pane_id })),
    read_status: (args) => ok(statusFor(args.pane_id)),
    wait: (args) => ok({ timed_out: false, statuses: args.pane_ids.map(statusFor) }),
    interrupt: (args) => ok({ pane_id: args.pane_id, sent: 'esc' }),
    pause_all: () => ok(out('pause_all')),
    read_receipt: (args) => ok({ ...out('read_receipt'), pane_id: args.pane_id }),
    read_note: (args) => ok({ ...out('read_note'), note: args.note }),
  };
}

function createStandInServer(fixtures = loadFixtures()) {
  const server = new McpServer({ name: SERVER_NAME, version: String(contracts.CONTRACT_VERSION) });
  const handlers = makeHandlers(fixtures);
  for (const name of contracts.TOOL_NAMES) {
    const tool = contracts.TOOLS[name];
    server.registerTool(name, {
      description: tool.description,
      inputSchema: tool.input,
      outputSchema: tool.output,
    }, async (args) => handlers[name](args));
  }
  return server;
}

async function main() {
  const server = createStandInServer();
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; anything for a person goes to stderr.
  process.stderr.write(`${SERVER_NAME}: ready on stdio (fixtures only; starts nothing)\n`);
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${SERVER_NAME}: failed to start: ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
}

module.exports = { createStandInServer, SERVER_NAME, WAITING_PANE };
