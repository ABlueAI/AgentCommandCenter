'use strict';

// S77: the per-pane dispatch shim (docs/COMPOSER-V1.md "V4": one shim per pane). Claude Code starts
// it as the Composer pane's only MCP server (S80 writes the --mcp-config). It relays MCP's stdio to
// the main process's named pipe (dispatch-pipe.js) and decides nothing: every check is the main
// process's.
//
// Run: node app/composer/dispatch-shim.js
//   MAKO_DISPATCH_PIPE   the pipe name (dispatch-pipe.js buildPipeName)
//   MAKO_DISPATCH_TOKEN  this pane's token (64 hex characters); removed from the environment once read,
//                        with the pane's MAKO_DISPATCH_PANE_REF it was expanded from (composer-wiring.js)
//
// A missing or malformed variable, or a pipe that can't be reached, exits non-zero with the reason
// on stderr (Claude Code shows the server as failed), never a silent stand-in.

const net = require('net');
const { isPipeName } = require('./dispatch-pipe');

function fail(why) {
  process.stderr.write(`mako-dispatch-shim: ${why}\n`);
  process.exit(1);
}

function main() {
  const pipeName = process.env.MAKO_DISPATCH_PIPE;
  const token = process.env.MAKO_DISPATCH_TOKEN;
  delete process.env.MAKO_DISPATCH_TOKEN;
  // S80: the pane's own copy, which the --mcp-config expands into MAKO_DISPATCH_TOKEN (composer-wiring.js).
  delete process.env.MAKO_DISPATCH_PANE_REF;
  // S80 part 2b: a lane worker's copy, which its --mcp-config expands the same way (ask-wiring.js).
  delete process.env.MAKO_ASK_PANE_REF;
  if (!isPipeName(pipeName)) fail('MAKO_DISPATCH_PIPE is missing or not a Mako dispatch pipe');
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) fail('MAKO_DISPATCH_TOKEN is missing or malformed');
  const socket = net.connect(pipeName);
  socket.once('connect', () => {
    socket.write(JSON.stringify({ token }) + '\n');
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
  socket.on('error', (err) => fail(`the dispatch pipe failed (${err && err.code ? err.code : 'error'})`));
  let stdinEnded = false;
  // The pipe closing while the pane still talks means Mako refused the token or stopped: say so.
  socket.on('close', () => (stdinEnded ? process.exit(0) : fail('the dispatch pipe closed (token refused, or Mako stopped)')));
  process.stdin.on('end', () => { stdinEnded = true; socket.end(); });
}

if (require.main === module) main();

module.exports = { main };
