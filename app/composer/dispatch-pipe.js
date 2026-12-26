'use strict';

// S77: the dispatch server's transport (docs/COMPOSER-V1.md "V4": MCP over stdio, one shim per pane,
// bridged to the main process by a named pipe with a per-pane token, the pane-status pipe's
// pattern; no localhost port).
//
//   Composer pane --stdio--> dispatch-shim.js --named pipe--> this listener --> MCP server for the
//                                                                          caller its token named
//
// The first line a connection sends is the handshake {"token":"<64 hex>"}. A token the registry
// doesn't know, a malformed or late handshake, or a second live connection for the same caller
// closes the connection without an answer. After the handshake the connection carries MCP's
// newline-delimited JSON-RPC, exactly as stdio does, to a server built for that caller only; no
// message can name another caller.
//
// THE PIPE NAME IS NOT A SECRET; the token is the authority. On Windows the name is
// \\.\pipe\mako-dispatch-<hex>. Elsewhere (the tests) it is a Unix socket path ending in
// mako-dispatch-<hex>.sock. Neither is a TCP port. Not verified: whether Node creates the Windows pipe
// with PIPE_REJECT_REMOTE_CLIENTS, so whether an authenticated SMB client could reach it by name;
// the token still holds either way (the pane-status pipe shares the question; S80 checks it).
//
// `net` is injected; this module starts no process and kills none.

const path = require('path');
const { ReadBuffer, serializeMessage } = require('@modelcontextprotocol/sdk/shared/stdio.js');

const HANDSHAKE_MS = 5000;
const MAX_HANDSHAKE_BYTES = 256;
const MAX_MESSAGE_BYTES = 1024 * 1024; // one JSON-RPC message; the largest tool input is a few KiB
const MAX_CONNECTIONS = 8;
// Connections still in their handshake have their own, smaller cap, so silent local connections
// can't fill every slot and lock a Composer with a valid token out.
const MAX_UNAUTHENTICATED = 4;
// Rate limits (app/no-network-listener.test.js check 4). A Composer makes a few tool calls a minute
// and reconnects only when its pane restarts, so these are far above real use: a local process
// flooding the pipe with connections, or a connected caller flooding it with messages, is cut off
// instead of keeping the main process busy.
const MAX_CONNECTS_PER_SECOND = 20;
const MAX_MESSAGES_PER_SECOND = 50;

// A fixed one-second window: true while at most `max` events fell in the current second.
function createRateWindow(max, now) {
  const clock = typeof now === 'function' ? now : Date.now;
  let start = -Infinity;
  let count = 0;
  return function allow() {
    const t = clock();
    if (t - start >= 1000) { start = t; count = 0; }
    count += 1;
    return count <= max;
  };
}

const WIN_PIPE_RE = /^\\\\\.\\pipe\\mako-dispatch-[0-9a-f]{16,64}$/;
const SOCK_RE = /[\\/]mako-dispatch-[0-9a-f]{16,64}\.sock$/;

function buildPipeName(suffix, options) {
  const o = options || {};
  if (typeof suffix !== 'string' || !/^[0-9a-f]{16,64}$/.test(suffix)) throw new Error('dispatch-pipe: the suffix is 16 to 64 lower-case hex characters');
  const platform = o.platform || process.platform;
  if (platform === 'win32') return `\\\\.\\pipe\\mako-dispatch-${suffix}`;
  if (typeof o.socketDir !== 'string' || !path.isAbsolute(o.socketDir)) throw new Error('dispatch-pipe: a Unix socket needs an absolute socketDir');
  return path.join(o.socketDir, `mako-dispatch-${suffix}.sock`);
}

function isPipeName(name) {
  return typeof name === 'string' && (WIN_PIPE_RE.test(name) || (path.isAbsolute(name) && SOCK_RE.test(name)));
}

// An MCP transport over one socket (the SDK's Transport interface: start, send, close, and the
// onmessage, onclose and onerror callbacks), framed like stdio.
class SocketTransport {
  // onRateLimit(): told when the connection is closed for sending more than MAX_MESSAGES_PER_SECOND.
  constructor(socket, leftover, onRateLimit, now) {
    this._socket = socket;
    this._allowMessage = createRateWindow(MAX_MESSAGES_PER_SECOND, now);
    this._onRateLimit = typeof onRateLimit === 'function' ? onRateLimit : null;
    this._buffer = new ReadBuffer({ maxBufferSize: MAX_MESSAGE_BYTES });
    this._leftover = leftover && leftover.length ? leftover : null;
    this._closed = false;
    this._onData = (chunk) => this._read(chunk);
    this._onEnd = () => this.close();
    this._onError = (err) => { if (this.onerror) this.onerror(err); this.close(); };
  }

  async start() {
    this._socket.on('data', this._onData);
    this._socket.on('end', this._onEnd);
    this._socket.on('close', this._onEnd);
    this._socket.on('error', this._onError);
    if (this._leftover) { const l = this._leftover; this._leftover = null; this._read(l); }
  }

  _read(chunk) {
    if (this._closed) return;
    try {
      this._buffer.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      for (;;) {
        const msg = this._buffer.readMessage();
        if (msg === null) break;
        if (!this._allowMessage()) {
          if (this._onRateLimit) { try { this._onRateLimit(); } catch { /* the close below still happens */ } }
          if (this.onerror) this.onerror(new Error(`more than ${MAX_MESSAGES_PER_SECOND} messages a second`));
          this.close();
          return;
        }
        if (this.onmessage) this.onmessage(msg);
      }
    } catch (err) {
      // Oversize or not JSON-RPC: the connection is dropped, never read further.
      if (this.onerror) this.onerror(err);
      this.close();
    }
  }

  async send(message) {
    if (this._closed) throw new Error('the dispatch connection is closed');
    await new Promise((resolve, reject) => {
      this._socket.write(serializeMessage(message), (err) => (err ? reject(err) : resolve()));
    });
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    this._buffer.clear();
    try { this._socket.destroy(); } catch { /* already gone */ }
    if (this.onclose) this.onclose();
  }
}

/**
 * deps:
 *   net             node's net module (injected)
 *   pipeName        from buildPipeName()
 *   tokens          createTokenRegistry() (dispatch-server.js)
 *   serve(identity) returns an MCP server (createDispatchMcpServer) for that caller
 *   log(line)       never receives a token or a message body
 *   now()           optional clock for the rate limits (tests); Date.now by default
 *   maxPerCaller    optional: live connections one caller may hold at once, 1 by default (the
 *                   Composer's one MCP connection); the write route's per-write hooks allow a few
 */
function createDispatchPipe(deps) {
  const d = deps || {};
  if (!d.net || typeof d.net.createServer !== 'function') throw new Error('dispatch-pipe: net is required');
  if (!isPipeName(d.pipeName)) throw new Error('dispatch-pipe: pipeName must come from buildPipeName()');
  if (!d.tokens || typeof d.tokens.resolve !== 'function') throw new Error('dispatch-pipe: the token registry is required');
  if (typeof d.serve !== 'function') throw new Error('dispatch-pipe: serve is required');
  if (typeof d.log !== 'function') throw new Error('dispatch-pipe: log is required (refused connections must be visible)');
  const log = d.log;
  const onFatal = typeof d.onFatal === 'function' ? d.onFatal : () => {};
  const handshakeMs = Number.isInteger(d.handshakeMs) ? d.handshakeMs : HANDSHAKE_MS;
  const allowConnect = createRateWindow(MAX_CONNECTS_PER_SECOND, d.now);
  if (d.maxPerCaller !== undefined && !(Number.isInteger(d.maxPerCaller) && d.maxPerCaller >= 1 && d.maxPerCaller <= MAX_CONNECTIONS)) {
    throw new Error(`dispatch-pipe: maxPerCaller must be a whole number from 1 to ${MAX_CONNECTIONS}`);
  }
  const maxPerCaller = d.maxPerCaller === undefined ? 1 : d.maxPerCaller;

  let server = null;
  let live = 0;
  let unauthenticated = 0;
  const sockets = new Set(); // every open connection, so stop() can end them
  const liveCallers = new Map(); // caller_id -> the Set of its live sockets
  const counters = { refused: 0, served: 0 };

  function refuse(socket, why) {
    counters.refused += 1;
    log(`[dispatch] connection refused: ${why}`);
    try { socket.destroy(); } catch { /* already gone */ }
  }

  function handleConnection(socket) {
    if (!allowConnect()) { refuse(socket, `more than ${MAX_CONNECTS_PER_SECOND} connections a second`); return; }
    if (live >= MAX_CONNECTIONS) { refuse(socket, 'too many connections'); return; }
    if (unauthenticated >= MAX_UNAUTHENTICATED) { refuse(socket, 'too many connections waiting for a handshake'); return; }
    live += 1;
    unauthenticated += 1;
    sockets.add(socket);
    let released = false;
    let authed = false;
    const release = () => {
      if (released) return;
      released = true;
      live -= 1;
      if (!authed) unauthenticated -= 1;
      sockets.delete(socket);
    };
    socket.once('close', release);
    let buf = Buffer.alloc(0);
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; refuse(socket, 'no handshake in time'); } }, handshakeMs);
    const onData = (chunk) => {
      if (done) return;
      buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')]);
      const nl = buf.indexOf(0x0a);
      if (nl === -1) {
        if (buf.length > MAX_HANDSHAKE_BYTES) { done = true; clearTimeout(timer); refuse(socket, 'handshake too long'); }
        return;
      }
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      if (!released) { unauthenticated -= 1; authed = true; }
      if (nl > MAX_HANDSHAKE_BYTES) { refuse(socket, 'handshake too long'); return; }
      let token;
      try {
        const h = JSON.parse(buf.subarray(0, nl).toString('utf8'));
        token = h && typeof h === 'object' && Object.keys(h).length === 1 ? h.token : undefined;
      } catch { token = undefined; }
      const identity = d.tokens.resolve(token);
      if (!identity) { refuse(socket, 'unknown token'); return; }
      const held = liveCallers.get(identity.caller_id) || new Set();
      if (held.size >= maxPerCaller) {
        refuse(socket, maxPerCaller === 1 ? `caller ${identity.caller_id} already has a live connection` : `caller ${identity.caller_id} already has ${held.size} live connections`);
        return;
      }
      held.add(socket);
      liveCallers.set(identity.caller_id, held);
      socket.once('close', () => {
        held.delete(socket);
        if (held.size === 0 && liveCallers.get(identity.caller_id) === held) liveCallers.delete(identity.caller_id);
      });
      counters.served += 1;
      const transport = new SocketTransport(socket, buf.subarray(nl + 1), () => {
        counters.refused += 1;
        log(`[dispatch] connection of ${identity.caller_id} closed: more than ${MAX_MESSAGES_PER_SECOND} messages a second`);
      }, d.now);
      let mcp;
      try { mcp = d.serve(identity); } catch (e) { refuse(socket, `no server for the caller: ${e && e.message ? e.message : e}`); return; }
      mcp.connect(transport).catch((e) => { log(`[dispatch] connection failed: ${e && e.message ? e.message : e}`); transport.close(); });
    };
    socket.on('data', onData);
    socket.on('error', (err) => {
      if (!done) { done = true; clearTimeout(timer); refuse(socket, `socket error before the handshake (${(err && err.code) || 'error'})`); return; }
      try { socket.destroy(); } catch { /* gone */ }
    });
  }

  // Resolves { ok: true } once listening, or { ok: false, error } if the pipe couldn't be bound.
  function start() {
    if (server) return Promise.resolve({ ok: true, pipeName: d.pipeName });
    return new Promise((resolve) => {
      let settled = false;
      let s;
      try { s = d.net.createServer(handleConnection); } catch (e) { resolve({ ok: false, error: (e && e.code) || 'create-failed' }); return; }
      s.on('error', (err) => {
        const code = (err && err.code) || 'unknown';
        log(`[dispatch] pipe error: ${code}`);
        if (!settled) { settled = true; try { s.close(); } catch { /* never bound */ } resolve({ ok: false, error: code }); return; }
        // After it was listening: the owner is told, so it stops claiming a working server.
        try { onFatal(code); } catch { /* a failing handler must not take the process down */ }
      });
      try {
        s.listen(d.pipeName, () => {
          settled = true;
          server = s;
          resolve({ ok: true, pipeName: d.pipeName });
        });
      } catch (e) {
        settled = true;
        resolve({ ok: false, error: (e && e.code) || 'listen-failed' });
      }
    });
  }

  // Ends every open connection too: server.close() alone waits for them, so stop() would hang while
  // a Composer is connected and keep serving it.
  function stop() {
    for (const sock of sockets) { try { sock.destroy(); } catch { /* gone */ } }
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    return new Promise((resolve) => s.close(() => resolve()));
  }

  // Ends every live connection of a caller (its token was revoked, or its pane was replaced).
  function dropCaller(callerId) {
    const held = liveCallers.get(callerId);
    if (!held || held.size === 0) return false;
    log(`[dispatch] connection of ${callerId} ended by the app`);
    for (const sock of [...held]) { try { sock.destroy(); } catch { /* gone */ } }
    return true;
  }

  return { start, stop, dropCaller, counters: () => ({ ...counters, live, unauthenticated }) };
}

module.exports = { MAX_CONNECTIONS, MAX_UNAUTHENTICATED, MAX_CONNECTS_PER_SECOND, MAX_MESSAGES_PER_SECOND, createRateWindow, buildPipeName, isPipeName, createDispatchPipe, SocketTransport, HANDSHAKE_MS, MAX_MESSAGE_BYTES, MAX_HANDSHAKE_BYTES };
