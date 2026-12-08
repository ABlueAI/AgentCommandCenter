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
// \\.\pipe\mako-dispatch-<hex>. Elsewhere (the Linux CI and tests) it is a Unix socket path ending
// in mako-dispatch-<hex>.sock: also no port and nothing on the network.
//
// `net` is injected; this module starts no process and kills none.

const path = require('path');
const { ReadBuffer, serializeMessage } = require('@modelcontextprotocol/sdk/shared/stdio.js');

const HANDSHAKE_MS = 5000;
const MAX_HANDSHAKE_BYTES = 256;
const MAX_MESSAGE_BYTES = 1024 * 1024; // one JSON-RPC message; the largest tool input is a few KiB
const MAX_CONNECTIONS = 8;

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
  constructor(socket, leftover) {
    this._socket = socket;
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
 */
function createDispatchPipe(deps) {
  const d = deps || {};
  if (!d.net || typeof d.net.createServer !== 'function') throw new Error('dispatch-pipe: net is required');
  if (!isPipeName(d.pipeName)) throw new Error('dispatch-pipe: pipeName must come from buildPipeName()');
  if (!d.tokens || typeof d.tokens.resolve !== 'function') throw new Error('dispatch-pipe: the token registry is required');
  if (typeof d.serve !== 'function') throw new Error('dispatch-pipe: serve is required');
  const log = typeof d.log === 'function' ? d.log : () => {};
  const handshakeMs = Number.isInteger(d.handshakeMs) ? d.handshakeMs : HANDSHAKE_MS;

  let server = null;
  let live = 0;
  const liveCallers = new Set();
  const counters = { refused: 0, served: 0 };

  function refuse(socket, why) {
    counters.refused += 1;
    log(`[dispatch] connection refused: ${why}`);
    try { socket.destroy(); } catch { /* already gone */ }
  }

  function handleConnection(socket) {
    if (live >= MAX_CONNECTIONS) { refuse(socket, 'too many connections'); return; }
    live += 1;
    let released = false;
    const release = () => { if (!released) { released = true; live -= 1; } };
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
      if (nl > MAX_HANDSHAKE_BYTES) { refuse(socket, 'handshake too long'); return; }
      let token;
      try {
        const h = JSON.parse(buf.subarray(0, nl).toString('utf8'));
        token = h && typeof h === 'object' && Object.keys(h).length === 1 ? h.token : undefined;
      } catch { token = undefined; }
      const identity = d.tokens.resolve(token);
      if (!identity) { refuse(socket, 'unknown token'); return; }
      if (liveCallers.has(identity.caller_id)) { refuse(socket, `caller ${identity.caller_id} already has a live connection`); return; }
      liveCallers.add(identity.caller_id);
      socket.once('close', () => liveCallers.delete(identity.caller_id));
      counters.served += 1;
      const transport = new SocketTransport(socket, buf.subarray(nl + 1));
      let mcp;
      try { mcp = d.serve(identity); } catch (e) { refuse(socket, `no server for the caller: ${e && e.message ? e.message : e}`); return; }
      mcp.connect(transport).catch((e) => { log(`[dispatch] connection failed: ${e && e.message ? e.message : e}`); transport.close(); });
    };
    socket.on('data', onData);
    socket.on('error', () => { if (!done) { done = true; clearTimeout(timer); } try { socket.destroy(); } catch { /* gone */ } });
  }

  // Resolves { ok: true } once listening, or { ok: false, error } if the pipe couldn't be bound.
  function start() {
    if (server) return Promise.resolve({ ok: true, pipeName: d.pipeName });
    return new Promise((resolve) => {
      let settled = false;
      const s = d.net.createServer(handleConnection);
      s.on('error', (err) => {
        const code = (err && err.code) || 'unknown';
        log(`[dispatch] pipe error: ${code}`);
        if (!settled) { settled = true; try { s.close(); } catch { /* never bound */ } resolve({ ok: false, error: code }); }
      });
      s.listen(d.pipeName, () => {
        settled = true;
        server = s;
        resolve({ ok: true, pipeName: d.pipeName });
      });
    });
  }

  function stop() {
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    return new Promise((resolve) => s.close(() => resolve()));
  }

  return { start, stop, counters: () => ({ ...counters, live }) };
}

module.exports = { buildPipeName, isPipeName, createDispatchPipe, SocketTransport, HANDSHAKE_MS, MAX_MESSAGE_BYTES, MAX_HANDSHAKE_BYTES };
