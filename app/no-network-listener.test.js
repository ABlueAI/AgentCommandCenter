'use strict';
// Run: node app/no-network-listener.test.js
//
// GUARD: Mako's own code opens no TCP, HTTP or WebSocket listener and no debug port.
//
// The flaw class this guards against: a local server that trusts "localhost". Any web page open in
// the PC's browser can send requests to 127.0.0.1 (fetch, a form post, an <img>, a WebSocket), and
// DNS rebinding can make a page's own hostname resolve to 127.0.0.1, so a listener that trusts
// loopback lets the open web reach it. Audited 2026-12-03: Mako has no such listener. Its
// listeners are Windows named pipes, which a browser cannot open (no web API addresses a named
// pipe): the pane-status pipe (pane-status/pane-status-pipe.js), guarded by a per-run token, and,
// from S77, the Composer's dispatch pipe (composer/dispatch-pipe.js), guarded by a per-pane token,
// with connection caps and per-second rate limits. For a named pipe, checks 1 and 2 below don't
// apply (no host or port is bound, and no web request reaches it); 3 and 4 do.
//
// This test fails as soon as app code under app/ (tests and test harnesses excluded) gains a way to
// open a listener or a debug port. Adding one is a sensitive-area change (AGENTS.md "Sensitive
// areas": network listeners), and it may only land together with ALL of:
//   1. bind to 127.0.0.1 only (never 0.0.0.0, ::, or a hostname);
//   2. Host and Origin allow-list checks on every request and WebSocket upgrade (DNS rebinding);
//   3. a per-session secret every client must present;
//   4. rate limiting.
// Then add the file to ALLOWED below with its exact counts, and say in the PR how each of the four
// is met and tested.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ' + String.fromCharCode(10003) + ' ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const LISTENER_RULE = 'A network listener or debug port may only be added together with: bind to 127.0.0.1 only, '
  + 'Host and Origin allow-list checks, a per-session secret, and rate limiting (see the header of '
  + 'app/no-network-listener.test.js).';

// What can open a listener or a debug port. Each match is counted per file.
const PATTERNS = [
  ['server factory', /\bcreateServer\b/g],
  ['listen call', /\.listen\s*\(/g],
  ['server class', /\b(?:net|http|https|http2|tls)\s*\.\s*Server\b|\bWebSocketServer\b|\bWebSocket\s*\.\s*Server\b/g],
  ['network module', /require\s*\(\s*['"`](?:node:)?(?:http|https|http2|net|tls|dgram|inspector|ws|express|fastify|koa|socket\.io)['"`]\s*\)/g],
  ['network module import', /\bfrom\s+['"`](?:node:)?(?:http|https|http2|net|tls|dgram|inspector|ws|express|fastify|koa|socket\.io)['"`]/g],
  ['dynamic network import', /\bimport\s*\(\s*['"`](?:node:)?(?:http|https|http2|net|tls|dgram|inspector|ws|express|fastify|koa|socket\.io)['"`]\s*\)/g],
  ['UDP socket', /\bcreateSocket\s*\(/g],
  // PowerShell and .NET listeners, for the scripts Mako's main process runs from scripts/.
  ['.NET listener', /\b(?:HttpListener|TcpListener|UdpClient|Sockets\.Socket)\b/g],
  ['debug port flag', /remote-debugging-(?:port|address)|--inspect(?:-brk|-port)?\b|\binspector\s*\.\s*open\s*\(|appendSwitch\s*\(\s*['"`]inspect/g],
];

// The only places allowed to match, with their exact counts. A change in either direction fails,
// so this list cannot go stale and a second listener in an allowed file is caught too.
const ALLOWED = {
  // The named-pipe transport: one createServer and one listen, plus one mention of each in its
  // own dependency check and comments. Its listen() target is checked below to be a pipe name.
  'pane-status/pane-status-pipe.js': { 'server factory': 2, 'listen call': 2 },
  // Injects the `net` module into the pipe transport above.
  'main.js': { 'network module': 1 },
  // The hook reporter: a CLIENT that connects to the pipe; it never listens.
  'pane-status/pane-status-reporter.js': { 'network module': 1 },
  // S77's dispatch pipe: one createServer and one listen, plus one mention of createServer in its
  // dependency check. Its listen() target is checked below to be a pipe name; the per-pane token,
  // the connection caps and the rate limits are tested in composer/dispatch-pipe.test.js.
  'composer/dispatch-pipe.js': { 'server factory': 2, 'listen call': 1 },
  // The Composer's MCP shim: a CLIENT that connects to the dispatch pipe; it never listens.
  'composer/dispatch-shim.js': { 'network module': 1 },
  // S80 part 2b: a lane worker's PreToolUse write hook, a CLIENT that connects to the app's write
  // pipe (a pipe name it checks, never a port) for one answer; it never listens.
  'composer/write-hook.js': { 'network module': 1 },
  // S77's MCP Inspector rig: passes `net` to dispatch-pipe.js's listener above (a pipe name, never a
  // port) and listens on nothing itself; the app never loads it (composer/inspector-rig.test.js).
  'composer/inspector-rig.js': { 'network module': 1 },
};

// Test code is excluded: test files, test harnesses and fixtures, and the e2e driver (Playwright
// opens loopback debug ports on the dev copy while it runs; app/e2e/first-window-smoke.js says so).
const EXCLUDED_DIRS = new Set(['node_modules', '.git', '.worktrees', 'dist', 'source-material']);
function isTestCode(rel) {
  const base = path.posix.basename(rel);
  return rel.startsWith('e2e/') || /\.test\.js$/.test(base) || /\.Tests\.ps1$/.test(base)
    || /-harness\.(?:js|html)$/.test(base) || /^dockview-tripwire\./.test(base);
}
const SCANNED_EXT = /\.(?:js|cjs|mjs|ts|html|json|ps1|psm1|sh)$/;

function walk(dir, prefix, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(path.join(dir, entry.name), prefix + entry.name + '/', out);
    } else if (entry.isFile() && SCANNED_EXT.test(entry.name) && entry.name !== 'package-lock.json') {
      const rel = prefix + entry.name;
      if (!isTestCode(rel)) out.push(rel);
    }
  }
  return out;
}

function scan(rel, text) {
  const counts = {};
  for (const [name, re] of PATTERNS) {
    const n = (text.match(re) || []).length;
    if (n) counts[name] = n;
  }
  return counts;
}

process.stdout.write('\nno-network-listener: app code opens no TCP/HTTP/WebSocket listener or debug port\n');

// app/ (keys are relative to app/), and the repository's scripts/ folder, whose PowerShell and
// Node scripts the main process runs (keys start with '../scripts/').
const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts');
const files = walk(__dirname, '', []);
const scriptFiles = fs.existsSync(SCRIPTS_DIR) ? walk(SCRIPTS_DIR, '../scripts/', []) : [];
assert(files.length > 50 && files.includes('main.js') && files.includes('renderer/app.js')
  && files.includes('package.json'), `the scan covers the app's code (${files.length} files)`);
assert(scriptFiles.includes('../scripts/remove-agent.ps1') && !scriptFiles.some((f) => /\.Tests\.ps1$/.test(f)),
  `the scan covers scripts/ without its Pester tests (${scriptFiles.length} files)`);

const found = {};
for (const rel of [...files, ...scriptFiles]) {
  const counts = scan(rel, fs.readFileSync(path.join(__dirname, rel), 'utf8'));
  if (Object.keys(counts).length) found[rel] = counts;
}

for (const [rel, counts] of Object.entries(found)) {
  const allowed = ALLOWED[rel] || {};
  for (const [name, n] of Object.entries(counts)) {
    assert(allowed[name] === n, `${rel}: ${n} x ${name}`
      + (allowed[name] === n ? ' (known, allowed)' : ` -- NOT ALLOWED (allowed: ${allowed[name] || 0}). ${LISTENER_RULE}`));
  }
}
for (const [rel, allowed] of Object.entries(ALLOWED)) {
  for (const [name, n] of Object.entries(allowed)) {
    const got = (found[rel] && found[rel][name]) || 0;
    if (got !== n) assert(false, `${rel}: the allow-list expects ${n} x ${name} but found ${got}; update ALLOWED to match`);
  }
}

// The one allowed listen() binds a Windows named pipe, never a port or a host.
{
  const pipeSrc = fs.readFileSync(path.join(__dirname, 'pane-status', 'pane-status-pipe.js'), 'utf8');
  // Every listen() given an argument; the other match is the comment "`server.listen()` is ...".
  const listens = (pipeSrc.match(/\.listen\s*\(([^)]*)\)/g) || []).filter((m) => !/^\.listen\s*\(\s*\)$/.test(m));
  assert(listens.length === 1 && /^\.listen\s*\(\s*pipeName\s*\)$/.test(listens[0]),
    'the pane-status transport listens on pipeName alone (no port, no host)');
  const pipeMod = require('./pane-status/pane-status-pipe');
  const name = pipeMod.buildPipeName('0123456789abcdef');
  assert(name.startsWith('\\\\.\\pipe\\'), 'pipeName is a local Windows named pipe (\\\\.\\pipe\\...)');
  let refusedNonHex = false;
  try { pipeMod.buildPipeName('127.0.0.1:8080'); } catch (e) { refusedNonHex = /hex/.test(String(e && e.message)); }
  assert(refusedNonHex, 'buildPipeName refuses anything but a hex suffix, so it can never become host:port');
}

// The dispatch pipe's one listen() binds a pipe name too, and its names can't become host:port.
{
  const src = fs.readFileSync(path.join(__dirname, 'composer', 'dispatch-pipe.js'), 'utf8');
  const listens = src.match(/\.listen\s*\(([^,)]*)/g) || [];
  assert(listens.length === 1 && /^\.listen\s*\(\s*d\.pipeName\s*$/.test(listens[0]),
    'the dispatch pipe listens on d.pipeName alone (no port, no host)');
  assert(/if \(!isPipeName\(d\.pipeName\)\) throw/.test(src), 'the dispatch pipe refuses a pipeName that buildPipeName() did not make');
  const dp = require('./composer/dispatch-pipe');
  assert(dp.buildPipeName('0123456789abcdef', { platform: 'win32' }).startsWith('\\\\.\\pipe\\'),
    'the dispatch pipeName is a local Windows named pipe on Windows');
  assert(!dp.isPipeName('127.0.0.1:8080') && !dp.isPipeName('8080') && !dp.isPipeName('localhost'),
    'isPipeName refuses a host, a port and host:port');
  assert(dp.MAX_CONNECTS_PER_SECOND > 0 && dp.MAX_MESSAGES_PER_SECOND > 0, 'the dispatch pipe has rate limits (check 4)');
}

// The detector itself: each pattern catches a typical listener (a guard that cannot fail proves nothing).
{
  const samples = {
    'server factory': "require('http').createServer((q, s) => s.end()).listen(8080)",
    'listen call': 'server.listen(0, "127.0.0.1")',
    'server class': "new WebSocketServer({ port: 8080 })",
    'network module': "const http = require('node:http');",
    'network module import': "import { WebSocketServer } from 'ws';",
    'dynamic network import': "const http = await import('node:http');",
    'UDP socket': "dgram.createSocket('udp4')",
    '.NET listener': '$l = [System.Net.HttpListener]::new()',
    'debug port flag (Electron switch)': "app.commandLine.appendSwitch('inspect', '9229')",
    'debug port flag': "app.commandLine.appendSwitch('remote-debugging-port', '9222')",
  };
  for (const [label, sample] of Object.entries(samples)) {
    const name = label.replace(/ \(.*\)$/, '');
    assert((scan('sample.js', sample)[name] || 0) >= 1, `the scan detects a ${label}: ${sample}`);
  }
  assert(Object.keys(scan('sample.js', "const x = require('path'); fetch('https://example.com');")).length === 0,
    'ordinary code with an outbound https URL is not flagged');
}

process.stdout.write('\nno-network-listener: ' + passed + ' passed, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
