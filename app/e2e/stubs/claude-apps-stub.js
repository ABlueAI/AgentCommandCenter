'use strict';
// S96: a stand-in for Claude Code in the apps pane smoke check (app/e2e/apps-pane-smoke.js). It
// appends one JSON line to apps-stub.log beside itself: its arguments, its folder, and whether each
// environment name that matters is set (the value for the non-secret ones, never a token's value).
// It prints a marker line into the pane and stays running like an interactive session. It reads
// nothing else and talks to no network. Only the smoke check points Mako at it.

const fs = require('fs');
const path = require('path');

const pick = (name) => (Object.prototype.hasOwnProperty.call(process.env, name) ? process.env[name] : null);
const env = {
  ENABLE_CLAUDEAI_MCP_SERVERS: pick('ENABLE_CLAUDEAI_MCP_SERVERS'),
  NODE_OPTIONS: pick('NODE_OPTIONS'),
  CLAUDE_CODE_SKIP_PROMPT_HISTORY: pick('CLAUDE_CODE_SKIP_PROMPT_HISTORY'),
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: pick('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB'),
  GH_TOKEN: pick('GH_TOKEN') === null ? null : 'set',
  GIT_CONFIG_COUNT: pick('GIT_CONFIG_COUNT'),
};
fs.appendFileSync(path.join(__dirname, 'apps-stub.log'),
  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env, at: new Date().toISOString() }) + '\n');
process.stdout.write('mako-e2e apps stub ready\r\n');
setInterval(() => {}, 60000);
