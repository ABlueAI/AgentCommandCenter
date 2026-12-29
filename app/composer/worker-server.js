'use strict';

// S78: the workers' own tool server (docs/COMPOSER-V1.md "V2b"): exactly one tool, "ask".
//
// A worker pane asks Blue a question through "ask" instead of typing it into its terminal. The
// question becomes a card with buttons on the brain tab (it reads pending() every 5 seconds); only Blue's own
// click answers it (answer(), an app-only method no pane can reach), and the answer goes back to the
// worker as the tool's result. Nothing is ever typed into a pane here, and the question is the
// worker's text: data for Blue to read, never an instruction to Mako or the Composer.
//
// Transport: the same named-pipe listener and shim as the dispatch server (dispatch-pipe.js,
// dispatch-shim.js), run as a second listener with its OWN token registry, so a worker's token can
// never reach the Composer's dispatch tools: serve(identity) returns createWorkerMcpServer() for it.
// S80 starts that listener, mints each worker's token and writes the worker's --mcp-config, as it
// does for the Composer's.
//
// deps for createAskBroker:
//   log            the event log (event-log.js): { append }
//   onEvent(e)     tells the app: worker_question, question_answered, question_expired
//   now(), randomId()   clock and ids (fakes in the tests)
//   setTimer(fn, ms), clearTimer(t)   optional (setTimeout and clearTimeout by default)
//   waitMs         optional: how long an ask waits for Blue before answering { answered: false }

const { sliceWhole } = require('../slice-whole');
const crypto = require('crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const contracts = require('./contracts');

const SERVER_NAME = 'mako-worker';
const ASK_WAIT_MS = 10 * 60 * 1000; // then the worker hears "not answered yet"; the card stays up
const MAX_OPEN_PER_PANE = 1;
// A question the worker stopped waiting for stays up as a card for Blue, so cards (waiting or not)
// are capped too: past this, ask refuses until Blue answers one or the pane ends.
const MAX_CARDS_PER_PANE = 3;

class AskError extends Error {
  constructor(message) { super(message); this.name = 'AskError'; }
}

function createAskBroker(deps) {
  const d = deps || {};
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('ask broker needs the event log');
  if (typeof d.onEvent !== 'function') throw new TypeError('ask broker needs onEvent (a question must reach Blue)');
  const randomId = typeof d.randomId === 'function' ? d.randomId : () => crypto.randomBytes(6).toString('hex');
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : (t) => clearTimeout(t);
  const waitMs = Number.isInteger(d.waitMs) ? d.waitMs : ASK_WAIT_MS;
  const open = new Map(); // question_id -> { pane_id, question, options, resolve, timer, expired }
  const onEvent = (e) => { try { d.onEvent(e); } catch { /* the log holds the record */ } };
  const unlisten = (q) => {
    if (q.signal && q.onAbort) q.signal.removeEventListener('abort', q.onAbort);
    q.signal = null;
    q.onAbort = null;
  };

  // ask(paneId, args, signal?) -> Promise<{ question_id, answered, answer? }>
  //   signal: the MCP request's AbortSignal; a cancelled ask stops waiting like a timed-out one.
  function ask(paneId, args, signal) {
    if (!contracts.schemas.Id.safeParse(paneId).success) throw new AskError('not a pane id');
    const parsed = contracts.WORKER_TOOLS.ask.input.safeParse(args === undefined ? {} : args);
    if (!parsed.success) throw new AskError(`ask: ${contracts.describeIssues(parsed.error)}`);
    if ([parsed.data.question, ...(parsed.data.options || [])].some((t) => !t.trim())) throw new AskError('ask: the question and each option need words, not only spaces');
    const mine = [...open.values()].filter((q) => q.pane_id === paneId && !q.expired);
    if (mine.length >= MAX_OPEN_PER_PANE) throw new AskError(`this pane already has a question waiting for Blue (${[...open.entries()].find(([, q]) => q === mine[0])[0]}); wait for its answer`);
    const cards = [...open.values()].filter((q) => q.pane_id === paneId).length;
    if (cards >= MAX_CARDS_PER_PANE) throw new AskError(`this pane already has ${cards} questions Blue hasn't answered yet; wait for Blue to answer one`);
    if (signal && signal.aborted) throw new AskError('the ask was cancelled before it reached Blue');
    const questionId = `q-${randomId()}`;
    // The question text is the worker's: it goes to Blue's card and the log's reason as data only.
    const res = d.log.append({ kind: 'state', pane_id: paneId, to: 'needs_you', reason: `asked Blue a question (${questionId})` });
    const problems = res && res.ok === true ? [] : [`question not recorded: ${(res && res.reason) || 'no answer from the event log'}`];
    const q = { pane_id: paneId, question: parsed.data.question, options: parsed.data.options || null, at: Date.now(), resolve: null, timer: null, expired: false };
    const answered = new Promise((resolve) => { q.resolve = resolve; });
    // The worker stops waiting (the wait ran out, or its request was cancelled): the card stays up
    // for Blue; the worker is told it isn't answered yet, never given a guess.
    const stopWaiting = () => {
      if (!open.has(questionId) || q.expired) return;
      q.expired = true;
      clearTimer(q.timer);
      unlisten(q);
      onEvent({ type: 'question_expired', pane_id: paneId, question_id: questionId });
      q.resolve({ question_id: questionId, answered: false });
    };
    q.timer = setTimer(stopWaiting, waitMs);
    if (signal && typeof signal.addEventListener === 'function' && typeof signal.removeEventListener === 'function') {
      q.signal = signal;
      q.onAbort = stopWaiting;
      signal.addEventListener('abort', stopWaiting, { once: true });
    }
    open.set(questionId, q);
    // The card is the only place the question reaches Blue (the log holds only its id). An onEvent that
    // throws refuses the ask. The brain tab draws the card later, from pending(): if it can't, it says so
    // there and in Logs, and the worker hears `answered: false` once its wait ends.
    try {
      d.onEvent({ type: 'worker_question', pane_id: paneId, question_id: questionId, question: q.question, ...(q.options ? { options: q.options } : {}), ...(problems.length ? { problems } : {}) });
    } catch (e) {
      open.delete(questionId);
      clearTimer(q.timer);
      unlisten(q);
      throw new AskError(sliceWhole(`the question could not be shown to Blue: ${e && e.message ? e.message : String(e)}`, 300));
    }
    return answered;
  }

  // Blue's own click (app-only; no tool reaches it). With options, the answer must be one of them.
  function answer(questionId, text) {
    const q = open.get(questionId);
    if (!q) return { ok: false, reason: 'no such question waiting' };
    if (typeof text !== 'string' || !text.trim() || text.length > 1000) return { ok: false, reason: 'an answer is 1 to 1,000 characters' };
    if (q.options && !q.options.includes(text)) return { ok: false, reason: 'the answer is not one of the question\'s buttons' };
    open.delete(questionId);
    clearTimer(q.timer);
    unlisten(q);
    onEvent({ type: 'question_answered', pane_id: q.pane_id, question_id: questionId });
    if (q.expired) return { ok: true, delivered: false, reason: 'the worker stopped waiting; ask it again from the pane' };
    q.resolve({ question_id: questionId, answered: true, answer: text });
    return { ok: true, delivered: true };
  }

  // The pane is gone: its open questions are closed and shown as such.
  function dropPane(paneId) {
    for (const [id, q] of open) {
      if (q.pane_id !== paneId) continue;
      open.delete(id);
      clearTimer(q.timer);
      unlisten(q);
      if (!q.expired) q.resolve({ question_id: id, answered: false });
      onEvent({ type: 'question_expired', pane_id: paneId, question_id: id });
    }
  }

  const pending = () => [...open.entries()].map(([id, q]) => ({ question_id: id, pane_id: q.pane_id, question: q.question, options: q.options, waiting: !q.expired, asked_at: q.at }));

  return { ask, answer, dropPane, pending };
}

// One server per worker connection, answering for the pane its token named. Exactly one tool.
function createWorkerMcpServer(broker, caller) {
  if (!caller || !contracts.schemas.Id.safeParse(caller.caller_id).success) throw new TypeError('a worker server needs a caller');
  if (caller.role !== 'worker') throw new TypeError('a worker server answers only a worker token');
  const server = new McpServer({ name: SERVER_NAME, version: String(contracts.CONTRACT_VERSION) });
  const tool = contracts.WORKER_TOOLS.ask;
  server.registerTool('ask', { description: tool.description, inputSchema: tool.input, outputSchema: tool.output }, async (args, extra) => {
    let out;
    try {
      out = await broker.ask(caller.caller_id, args, extra && extra.signal);
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: sliceWhole(`ask refused: ${e && e.message ? e.message : String(e)}`, 500) }] };
    }
    const checked = tool.output.parse(out);
    return { content: [{ type: 'text', text: JSON.stringify(checked) }], structuredContent: checked };
  });
  return server;
}

module.exports = { SERVER_NAME, ASK_WAIT_MS, MAX_CARDS_PER_PANE, AskError, createAskBroker, createWorkerMcpServer };
