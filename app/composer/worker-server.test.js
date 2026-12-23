'use strict';
// Run: node app/composer/worker-server.test.js
//
// S78 (V2b): the workers' own tool server, model-free. The ask broker on a fake clock: a question
// becomes a card for Blue and waits; only Blue's answer (an app-only call) answers it, and with
// buttons only one of them; an unanswered question tells the worker "not answered", never a guess.
// End to end: the same listener (dispatch-pipe.js) and shim (dispatch-shim.js) as the dispatch
// server, with the workers' own token registry, and the MCP SDK's client on the shim's stdio: the
// server lists exactly one tool, "ask"; a worker's token never reaches the dispatch tools.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const contracts = require('./contracts');
const { buildPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createTokenRegistry, createDispatchMcpServer } = require('./dispatch-server');
const { createAskBroker, createWorkerMcpServer, SERVER_NAME, MAX_CARDS_PER_PANE } = require('./worker-server');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
}
const SHIM = path.join(__dirname, 'dispatch-shim.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-worker-'));

function broker(o) {
  const events = [];
  const logged = [];
  const timers = [];
  let ids = 0;
  const b = createAskBroker({
    log: { append: (e) => { logged.push(e); return o && o.logFails ? { ok: false, reason: 'disk full' } : { ok: true }; } },
    onEvent: (e) => { if (o && o.cardFails && e.type === 'worker_question') throw new Error('the brain tab is not ready'); events.push(e); },
    randomId: () => `id${++ids}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
  });
  return { b, events, logged, timers };
}

async function main() {
  process.stdout.write('The ask broker\n');
  {
    const { b, events, logged } = broker();
    const p = b.ask('pane-1', { question: 'Should the cache live in userData or the repo?', options: ['userData', 'the repo'] });
    const card = events.find((e) => e.type === 'worker_question');
    assert(card && card.pane_id === 'pane-1' && card.question_id === 'q-id1' && card.options.length === 2, 'a question becomes a card with its buttons');
    assert(logged.length === 1 && logged[0].kind === 'state' && logged[0].to === 'needs_you' && !JSON.stringify(logged[0]).includes('cache'), 'the event log records that the pane asked Blue, without the worker\'s text');
    assert(b.answer('q-id1', 'somewhere else').ok === false, 'an answer that is not one of the buttons is refused');
    let threw = null;
    try { b.ask('pane-1', { question: 'A second one?' }); } catch (e) { threw = e; }
    assert(threw && /already has a question waiting/.test(threw.message), 'one question per pane at a time');
    const a = b.answer('q-id1', 'userData');
    assert(a.ok && a.delivered, 'Blue\'s answer is taken');
    const out = await p;
    assert(out.answered === true && out.answer === 'userData' && contracts.WORKER_TOOLS.ask.output.safeParse(out).success, 'the worker gets Blue\'s answer, in the contract\'s shape');
    assert(b.answer('q-id1', 'userData').ok === false, 'a question is answered once');
  }
  {
    const { b, events, timers } = broker();
    const p = b.ask('pane-2', { question: 'Is the old file still used?' });
    timers[0].fn(); // the wait ends with no answer
    const out = await p;
    assert(out.answered === false && !('answer' in out), 'no answer in time: the worker hears "not answered", never a made-up answer');
    assert(events.some((e) => e.type === 'question_expired') && b.pending()[0].waiting === false, 'the card stays up for Blue, marked as no longer waited for');
    const late = b.answer(out.question_id, 'yes');
    assert(late.ok && late.delivered === false && /ask it again/.test(late.reason), 'a late answer says the worker stopped waiting');
  }
  {
    const { b: bc, timers: tc } = broker({ cardFails: true });
    let cardErr = null;
    try { bc.ask('pane-9', { question: 'Which folder?' }); } catch (e) { cardErr = e; }
    assert(cardErr && cardErr.name === 'AskError' && /could not be shown to Blue/.test(cardErr.message) && /not ready/.test(cardErr.message), 'a card that can\'t be shown refuses the ask with the reason, so the worker never waits on a question Blue can\'t see');
    assert(bc.pending().length === 0 && tc.every((t) => t.cleared), 'and leaves no open question or timer behind');
  }
  {
    const { b, events } = broker({ logFails: true });
    const p = b.ask('pane-3', { question: 'Which branch?' });
    assert(events[0].problems && /not recorded: disk full/.test(events[0].problems[0]), 'a question the log could not record still reaches Blue, with the problem named');
    b.dropPane('pane-3');
    assert((await p).answered === false && b.pending().length === 0, 'a pane that is gone closes its question');
  }
  process.stdout.write('A cancelled ask, and the card cap (#539)\n');
  {
    const { b, events, timers } = broker();
    const ac = new AbortController();
    const p = b.ask('pane-5', { question: 'Which port?' }, ac.signal);
    ac.abort();
    const out = await withTimeout(p, 2000, 'a cancelled ask');
    assert(out.answered === false && !('answer' in out), 'a cancelled ask stops waiting: the worker hears "not answered"');
    assert(events.filter((e) => e.type === 'question_expired').length === 1 && b.pending()[0].waiting === false, 'its card stays up for Blue, marked as no longer waited for');
    assert(timers[0].cleared, 'and its wait timer is cleared');
    timers[0].fn();
    assert(events.filter((e) => e.type === 'question_expired').length === 1, 'the timer firing later changes nothing');
    const late = b.answer(out.question_id, '8080');
    assert(late.ok && late.delivered === false, 'Blue\'s later answer says the worker stopped waiting');
    const ac2 = new AbortController();
    ac2.abort();
    let threw = null;
    try { b.ask('pane-5', { question: 'Again?' }, ac2.signal); } catch (e) { threw = e; }
    assert(threw && /cancelled/.test(threw.message) && b.pending().length === 0, 'an ask already cancelled is refused and leaves no card');
  }
  {
    const { b } = broker();
    const listeners = [];
    const signal = { aborted: false, addEventListener: (t, fn) => listeners.push(fn), removeEventListener: (t, fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); } };
    const p = b.ask('pane-6', { question: 'Done?' }, signal);
    assert(listeners.length === 1, 'the ask listens for its request being cancelled');
    b.answer(b.pending()[0].question_id, 'yes');
    assert((await withTimeout(p, 2000, 'an answered ask')).answered === true && listeners.length === 0, 'once answered, it stops listening');
    const half = { aborted: false, addEventListener: () => {} }; // no removeEventListener: not a usable signal
    const p2 = b.ask('pane-6', { question: 'Again?' }, half);
    assert(b.answer(b.pending()[0].question_id, 'no').ok === true && (await withTimeout(p2, 2000, 'an ask with a half signal')).answered === true, 'a signal without removeEventListener is not listened to, so answering still works');
  }
  {
    const { b, timers } = broker();
    for (let i = 0; i < MAX_CARDS_PER_PANE; i++) {
      const p = b.ask('pane-8', { question: `Question ${i}?` });
      timers[timers.length - 1].fn(); // the worker stopped waiting; the card stays up
      await withTimeout(p, 2000, 'a timed-out ask');
    }
    assert(b.pending().filter((q) => q.pane_id === 'pane-8').length === MAX_CARDS_PER_PANE, `${MAX_CARDS_PER_PANE} unanswered cards stay up for Blue`);
    let threw = null;
    try { b.ask('pane-8', { question: 'One more?' }); } catch (e) { threw = e; }
    assert(threw && threw.name === 'AskError' && /hasn't answered yet/.test(threw.message), `a pane with ${MAX_CARDS_PER_PANE} unanswered cards can't add another: questions Blue hasn't answered count, waited for or not`);
    assert(b.pending().length === MAX_CARDS_PER_PANE, 'and no card is added');
    const other = b.ask('pane-9', { question: 'A different pane?' });
    assert(b.pending().filter((q) => q.pane_id === 'pane-9').length === 1, 'the cap is per pane: another pane can still ask');
    b.dropPane('pane-9');
    await withTimeout(other, 2000, 'the other pane\'s ask');
    b.answer(b.pending()[0].question_id, 'ok');
    const p = b.ask('pane-8', { question: 'Now?' });
    assert(b.pending().length === MAX_CARDS_PER_PANE, 'once Blue answers one, the pane may ask again');
    b.dropPane('pane-8');
    await withTimeout(p, 2000, 'an ask closed by its pane ending');
    assert(b.pending().length === 0, 'a pane that ends closes all its cards');
  }
  {
    const { b } = broker();
    for (const [args, why] of [[{}, 'no question'], [{ question: 'x', options: ['only one'] }, 'one button'], [{ question: 'x', run: 'rm -rf' }, 'an extra field'], [{ question: 'x\u001b[201~' }, 'a control character']]) {
      let threw = null;
      try { b.ask('pane-4', args); } catch (e) { threw = e; }
      assert(threw !== null, `a malformed ask is refused: ${why}`);
    }
  }

  process.stdout.write('End to end: exactly one tool\n');
  const suffix = crypto.randomBytes(8).toString('hex');
  const pipeName = process.platform === 'win32' ? buildPipeName(suffix, { platform: 'win32' }) : buildPipeName(suffix, { platform: 'linux', socketDir: dir });
  const workerTokens = createTokenRegistry();
  const { b, events } = broker();
  const logs = [];
  const pipe = createDispatchPipe({ net, pipeName, tokens: workerTokens, serve: (id) => createWorkerMcpServer(b, id), log: (l) => logs.push(l), handshakeMs: 500 });
  assert((await pipe.start()).ok, 'the workers\' listener starts');
  const token = workerTokens.mint({ caller_id: 'pane-7', role: 'worker' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [SHIM], env: { PATH: process.env.PATH || '', MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: token }, stderr: 'pipe' });
  const client = new Client({ name: 'worker-test', version: '1' });
  try {
    await withTimeout(client.connect(transport), 8000, 'connect');
    assert(client.getServerVersion().name === SERVER_NAME, 'the worker reaches its own server, not the dispatch server');
    const tools = (await client.listTools()).tools;
    assert(tools.length === 1 && tools[0].name === 'ask', '[T17] the workers\' tool server lists exactly one tool, "ask"');
    assert(tools[0].inputSchema.additionalProperties === false, 'its input is strict: an extra field is refused');
    for (const name of contracts.TOOL_NAMES) {
      const res = await client.callTool({ name, arguments: {} });
      assert(res.isError === true, `a worker can't call the dispatch tool ${name}`);
    }
    const call = client.callTool({ name: 'ask', arguments: { question: 'Keep the old flag?', options: ['keep', 'drop'] } });
    for (let i = 0; i < 50 && !events.some((e) => e.type === 'worker_question'); i++) await new Promise((r) => setTimeout(r, 20));
    const q = events.find((e) => e.type === 'worker_question');
    assert(q && q.pane_id === 'pane-7', 'the question is tied to the pane its token names, never an argument');
    b.answer(q.question_id, 'drop');
    const res = await withTimeout(call, 5000, 'ask');
    assert(!res.isError && res.structuredContent.answered === true && res.structuredContent.answer === 'drop', 'the worker gets Blue\'s answer through the tool');
    // #539: the worker cancels its ask (the MCP cancel notification): the question stops waiting
    const ac = new AbortController();
    const cancelled = client.callTool({ name: 'ask', arguments: { question: 'Still need this?' } }, undefined, { signal: ac.signal });
    cancelled.catch(() => {}); // the client rejects its own call; the server side is what is checked
    for (let i = 0; i < 50 && events.filter((e) => e.type === 'worker_question').length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    const q2 = events.filter((e) => e.type === 'worker_question')[1];
    ac.abort();
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'question_expired' && q2 && e.question_id === q2.question_id); i++) await new Promise((r) => setTimeout(r, 20));
    assert(q2 && events.some((e) => e.type === 'question_expired' && e.question_id === q2.question_id), 'a cancelled tool call marks its question as no longer waited for');
    assert(b.pending().some((x) => x.question_id === q2.question_id && x.waiting === false), 'and its card stays up for Blue');
  } finally {
    try { await client.close(); } catch { /* closed */ }
    await pipe.stop();
  }

  process.stdout.write('A worker token never reaches the dispatch tools\n');
  {
    let threw = null;
    try { createWorkerMcpServer(b, { caller_id: 'composer-1', role: 'composer' }); } catch (e) { threw = e; }
    assert(threw !== null, 'the worker server refuses a token that is not a worker\'s');
    threw = null;
    try { createDispatchMcpServer({ handle: async () => ({}) }, { caller_id: 'pane-7', role: 'worker' }); } catch (e) { threw = e; }
    assert(threw !== null, 'the dispatch server refuses a worker\'s token');
    // End to end: the Composer's own listener, with its own registry, refuses the worker's token.
    const composerTokens = createTokenRegistry();
    const composerToken = composerTokens.mint({ caller_id: 'composer-1', role: 'composer' });
    const suffix2 = crypto.randomBytes(8).toString('hex');
    const pipe2Name = process.platform === 'win32' ? buildPipeName(suffix2, { platform: 'win32' }) : buildPipeName(suffix2, { platform: 'linux', socketDir: dir });
    assert(composerTokens.resolve(token) === null, 'the workers\' registry is separate: a worker token means nothing to the Composer\'s');
    let served = 0;
    const logs2 = [];
    const pipe2 = createDispatchPipe({ net, pipeName: pipe2Name, tokens: composerTokens, serve: (id) => { served++; return createDispatchMcpServer({ handle: async () => ({}) }, id); }, log: (l) => logs2.push(l), handshakeMs: 2000 });
    assert((await pipe2.start()).ok, 'the Composer\'s listener starts');
    // The control: the Composer's own token gets through this listener and sees the dispatch tools.
    const t1 = new StdioClientTransport({ command: process.execPath, args: [SHIM], env: { PATH: process.env.PATH || '', MAKO_DISPATCH_PIPE: pipe2Name, MAKO_DISPATCH_TOKEN: composerToken }, stderr: 'pipe' });
    const c1 = new Client({ name: 'composer-at-dispatch', version: '1' });
    await withTimeout(c1.connect(t1), 8000, 'connect composer');
    const dispatchTools = (await withTimeout(c1.listTools(), 4000, 'composer listTools')).tools.map((x) => x.name).sort();
    assert(served === 1 && JSON.stringify(dispatchTools) === JSON.stringify([...contracts.TOOL_NAMES].sort()), 'the control: the Composer\'s token is served and lists the dispatch tools');
    try { await c1.close(); } catch { /* closed */ }
    const t2 = new StdioClientTransport({ command: process.execPath, args: [SHIM], env: { PATH: process.env.PATH || '', MAKO_DISPATCH_PIPE: pipe2Name, MAKO_DISPATCH_TOKEN: token }, stderr: 'pipe' });
    const c2 = new Client({ name: 'worker-at-dispatch', version: '1' });
    let connected = false;
    try { await withTimeout(c2.connect(t2), 4000, 'connect'); connected = true; } catch { /* refused: the log below says why */ }
    let listed = null;
    if (connected) { try { listed = (await withTimeout(c2.listTools(), 2000, 'listTools')).tools; } catch { /* refused: the log below says why */ } }
    // The shim did reach the listener: its refusal is in the log (a shim that never connected leaves none).
    for (let i = 0; i < 50 && !logs2.some((l) => /unknown token/.test(l)); i++) await new Promise((r) => setTimeout(r, 20));
    assert(logs2.some((l) => /connection refused: unknown token/.test(l)), 'the Composer\'s listener saw the worker\'s token and refused it as unknown');
    assert(served === 1 && listed === null, 'no dispatch server is made for it and no tool is listed');
    try { await c2.close(); } catch { /* closed */ }
    await pipe2.stop();
  }
}

// A promise that never settles would let node exit with code 0 before the summary: refuse that.
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { process.stderr.write('  x FAIL: the run ended before its summary (a promise never settled)\n'); process.exitCode = 1; } });
main().then(() => {
  finished = true;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
  process.stdout.write(`\ncomposer-worker-server: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => { finished = true; process.stderr.write(`crashed: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
