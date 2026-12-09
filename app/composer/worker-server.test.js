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
  {
    const { b } = broker();
    for (const [args, why] of [[{}, 'no question'], [{ question: 'x', options: ['only one'] }, 'one button'], [{ question: 'x', run: 'rm -rf' }, 'an extra field'], [{ question: 'x\u001b[201~' }, 'a control character']]) {
      let threw = null;
      try { b.ask('pane-4', args); } catch (e) { threw = e; }
      assert(threw !== null, `a malformed ask is refused: ${why}`);
    }
  }

  process.stdout.write('#539: a cancelled ask, and the cards a pane may have up\n');
  {
    const { b, events, timers } = broker();
    const ac = new AbortController();
    const p = b.ask('pane-5', { question: 'Which test runner?' }, { signal: ac.signal });
    ac.abort();
    const out = await withTimeout(p, 2000, 'the cancelled ask').catch((e) => ({ error: e.message }));
    assert(out.answered === false && !('answer' in out), 'a cancelled ask tells the worker "not answered"');
    assert(events.filter((e) => e.type === 'question_expired').length === 1 && b.pending()[0].waiting === false, 'its question is marked expired, and the card stays up for Blue');
    assert(timers[0].cleared, 'and its wait timer is cleared');
    timers[0].fn();
    assert(events.filter((e) => e.type === 'question_expired').length === 1, 'the timer firing later expires nothing twice');
    const late = b.answer(out.question_id, 'node');
    assert(late.ok && late.delivered === false, 'Blue\'s later answer says the worker stopped waiting');
  }
  {
    const { b, events } = broker();
    const ac = new AbortController();
    ac.abort();
    let threw = null;
    try { b.ask('pane-5', { question: 'x' }, { signal: ac.signal }); } catch (e) { threw = e; }
    assert(threw && threw.name === 'AskError' && /cancelled/.test(threw.message) && events.length === 0, 'an ask already cancelled is refused and shows no card');
  }
  {
    const { b, events } = broker();
    const ac = new AbortController();
    const p = b.ask('pane-5', { question: 'Keep it?', options: ['yes', 'no'] }, { signal: ac.signal });
    b.answer('q-id1', 'yes');
    ac.abort();
    assert((await p).answer === 'yes' && !events.some((e) => e.type === 'question_expired'), 'a cancel after Blue answered changes nothing');
  }
  {
    const { b, timers } = broker();
    const first = b.ask('pane-6', { question: 'First?' });
    timers[0].fn();
    await first;
    const second = b.ask('pane-6', { question: 'Second?' });
    assert(b.pending().length === 2 && b.pending()[0].waiting === false && b.pending()[1].waiting === true, 'once a question expires the worker may ask again: a second card goes up while the first stays');
    timers[1].fn();
    await second;
    b.ask('pane-6', { question: 'Third?' });
    timers[2].fn();
    let threw = null;
    try { b.ask('pane-6', { question: 'Fourth?' }); } catch (e) { threw = e; }
    assert(MAX_CARDS_PER_PANE === 3 && threw && threw.name === 'AskError' && /3 questions up for Blue/.test(threw.message), 'expired cards count: a pane has at most 3 cards up for Blue');
    b.answer('q-id1', 'ok');
    assert(b.ask('pane-6', { question: 'Fourth, after an answer?' }) instanceof Promise, 'once Blue answers one, the pane may ask again');
    assert(b.ask('pane-8', { question: 'Another pane?' }) instanceof Promise, 'the cap is per pane');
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
    assert(tools.length === 1 && tools[0].name === 'ask', 'the workers\' tool server lists exactly one tool, "ask"');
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
    // The worker's client cancels its call: the request's abort signal reaches the broker.
    const ac = new AbortController();
    const cancelled = client.callTool({ name: 'ask', arguments: { question: 'Cancel me?' } }, undefined, { signal: ac.signal }).catch((e) => e);
    for (let i = 0; i < 50 && events.filter((e) => e.type === 'worker_question').length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await withTimeout(cancelled, 5000, 'cancelled ask');
    for (let i = 0; i < 50 && !events.some((e) => e.type === 'question_expired'); i++) await new Promise((r) => setTimeout(r, 20));
    const exp = events.find((e) => e.type === 'question_expired');
    assert(exp && exp.pane_id === 'pane-7' && b.pending().some((x) => x.question_id === exp.question_id && x.waiting === false), 'a call the worker cancels expires its question; the card stays up for Blue');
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
    threw = null;
    try { createDispatchMcpServer({ handle: async () => ({}) }, { caller_id: 'pane-7', role: 'web-scout' }); } catch (e) { threw = e; }
    assert(threw !== null, 'the dispatch server refuses any role but a Composer\'s (an allowlist)');
    threw = null;
    try { createTokenRegistry().mint({ caller_id: 'pane-7', role: 'admin' }); } catch (e) { threw = e; }
    assert(threw instanceof TypeError, 'a token is minted only for a Composer or a worker');
  }
  {
    // End to end: a worker-role token on the Composer's own listener gets no dispatch tools.
    const suffix2 = crypto.randomBytes(8).toString('hex');
    const pipeName2 = process.platform === 'win32' ? buildPipeName(suffix2, { platform: 'win32' }) : buildPipeName(suffix2, { platform: 'linux', socketDir: dir });
    const tokens2 = createTokenRegistry();
    const handled = [];
    const core = { handle: async (...a) => { handled.push(a); return { ok: {} }; } };
    const pipe2 = createDispatchPipe({ net, pipeName: pipeName2, tokens: tokens2, serve: (id) => createDispatchMcpServer(core, id), log: () => {}, handshakeMs: 500 });
    assert((await pipe2.start()).ok, 'the Composer\'s listener starts');
    const wtok = tokens2.mint({ caller_id: 'pane-7', role: 'worker' });
    const t2 = new StdioClientTransport({ command: process.execPath, args: [SHIM], env: { PATH: process.env.PATH || '', MAKO_DISPATCH_PIPE: pipeName2, MAKO_DISPATCH_TOKEN: wtok }, stderr: 'pipe' });
    const c2 = new Client({ name: 'worker-on-dispatch', version: '1' });
    let tools2 = null;
    try {
      await withTimeout(c2.connect(t2), 5000, 'connect');
      tools2 = (await withTimeout(c2.listTools(), 3000, 'listTools')).tools;
    } catch { tools2 = null; }
    try { await c2.close(); } catch { /* closed */ }
    await pipe2.stop();
    assert((tools2 === null || tools2.length === 0) && handled.length === 0, 'a worker token on the Composer\'s listener can\'t connect or lists no tools, and reaches no dispatch call');
  }
}

main().then(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
  process.stdout.write(`\ncomposer-worker-server: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => { process.stderr.write(`crashed: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
