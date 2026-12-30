'use strict';
// S74: the made-up dev server of app/e2e/real-claude-leftovers.js. It is copied into the agent's folder,
// and the real Claude Code there starts it:  node mako-e2e-server.js <kind>
// It listens on a free port of this machine only, writes <kind>.server.json (its process ID, the ID of the
// program that started it, and its port) beside itself, and answers with its kind and process ID, so the
// check knows that it is this one that lives on. It ends by itself after LIFE_MS, whatever the check does.
const fs = require('fs');
const http = require('http');
const path = require('path');

const LIFE_MS = 240000;
const kind = String(process.argv[2]).replace(/[^a-z]/gi, '');
const server = http.createServer((req, res) => res.end(JSON.stringify({ kind, pid: process.pid })));
server.listen(0, '127.0.0.1', () => {
  const file = path.join(__dirname, `${kind}.server.json`);
  fs.writeFileSync(`${file}.new`, JSON.stringify({ kind, pid: process.pid, startedBy: process.ppid, port: server.address().port }));
  fs.renameSync(`${file}.new`, file); // never read half written
});
setTimeout(() => process.exit(0), LIFE_MS);
