'use strict';

// S78: the workers' own tool server (docs/COMPOSER-V1.md "V2b"): exactly one tool, "ask".
//
// A worker pane asks Blue a question through "ask" instead of typing it into its terminal. The
// question becomes a card with buttons on the brain tab (S81 draws it, from onEvent); only Blue's own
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
//   onEvent(e)     tells the brain tab: worker_question, question_answered, question_expired
//   now(), randomId()   clock and ids (fakes in the tests)
//   setTimer(fn, ms), clearTimer(t)   optional (setTimeout and clearTimeout by default)
//   waitMs         optional: how long an ask waits for Blue before answering { answered: false }

const crypto = require('crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const contracts = require('./contracts');

const SERVER_NAME = 'mako-worker';
const ASK_WAIT_MS = 10 * 60 * 1000; // then the worker hears "not answered yet"; the card stays up
const MAX_OPEN_PER_PANE = 1; // questions the worker is still waiting on
const MAX_CARDS_PER_PANE = 3; // cards up for Blue, waiting or expired, until he answers them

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

  // The worker stopped waiting (the wait ran out, or its tool call was cancelled): the card stays up
  // for Blue, and the worker is told it isn't answered yet, never given a guess.
  function expire(questionId, q) {
    if (!open.has(questionId) || q.expired) return;
    q.expired = true;
    clearTimer(q.timer);
    if (q.signal && q.onAbort) { try { q.signal.removeEventListener('abort', q.onAbort); } catch { /* gone either way */ } }
    onEvent({ type: 'question_expired', pane_id: q.pane_id, question_id: questionId });
    q.resolve({ question_id: questionId, answered: false });
  }

  // ask(paneId, args, opts) -> Promise<{ question_id, answered, answer? }>
  //   opts.signal: the MCP request's AbortSignal; a cancelled call expires its question.
  function ask(paneId, args, opts) {
    const signal = opts && opts.signal ? opts.signal : null;
    if (signal && signal.aborted) throw new AskError('the ask was cancelled before it reached Blue');
    if (!contracts.schemas.Id.safeParse(paneId).success) throw new AskError('not a pane id');
    const parsed = contracts.WORKER_TOOLS.ask.input.safeParse(args === undefined ? {} : args);
    if (!parsed.success) throw new AskError(`ask: ${contracts.describeIssues(parsed.error)}`);
    const mine = [...open.values()].filter((q) => q.pane_id === paneId && !q.expired);
    if (mine.length >= MAX_OPEN_PER_PANE) throw new AskError(`this pane already has a question waiting for Blue (${[...open.entries()].find(([, q]) => q === mine[0])[0]}); wait for its answer`);
    // Expired questions still have a card up: a worker can't fill Blue's screen with them.
    const cards = [...open.values()].filter((q) => q.pane_id === paneId).length;
    if (cards >= MAX_CARDS_PER_PANE) throw new AskError(`this pane already has ${cards} questions up for Blue; wait until he answers one`);
    const questionId = `q-${randomId()}`;
    // The question text is the worker's: it goes to Blue's card and the log's reason as data only.
    const res = d.log.append({ kind: 'state', pane_id: paneId, to: 'needs_you', reason: `asked Blue a question (${questionId})` });
    const problems = res && res.ok === true ? [] : [`question not recorded: ${(res && res.reason) || 'no answer from the event log'}`];
    const q = { pane_id: paneId, question: parsed.data.question, options: parsed.data.options || null, resolve: null, timer: null, expired: false, signal, onAbort: null };
    const answered = new Promise((resolve) => { q.resolve = resolve; });
    q.timer = setTimer(() => expire(questionId, q), waitMs);
    open.set(questionId, q);
    // The card is the only place the question reaches Blue (the log holds only its id), so a card
    // that can't be shown is the worker's refusal, never a silent 10-minute wait.
    try {
      d.onEvent({ type: 'worker_question', pane_id: paneId, question_id: questionId, question: q.question, ...(q.options ? { options: q.options } : {}), ...(problems.length ? { problems } : {}) });
    } catch (e) {
      open.delete(questionId);
      clearTimer(q.timer);
      throw new AskError(`the question could not be shown to Blue: ${e && e.message ? e.message : String(e)}`.slice(0, 300));
    }
    if (signal) {
      q.onAbort = () => expire(questionId, q);
      signal.addEventListener('abort', q.onAbort, { once: true });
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
    if (q.signal && q.onAbort) { try { q.signal.removeEventListener('abort', q.onAbort); } catch { /* gone either way */ } }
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
      if (q.signal && q.onAbort) { try { q.signal.removeEventListener('abort', q.onAbort); } catch { /* gone either way */ } }
      if (!q.expired) q.resolve({ question_id: id, answered: false });
      onEvent({ type: 'question_expired', pane_id: paneId, question_id: id });
    }
  }

  const pending = () => [...open.entries()].map(([id, q]) => ({ question_id: id, pane_id: q.pane_id, question: q.question, options: q.options, waiting: !q.expired }));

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
      // The request's abort signal: a cancelled call expires its question (the card stays up).
      out = await broker.ask(caller.caller_id, args, { signal: extra && extra.signal ? extra.signal : null });
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `ask refused: ${e && e.message ? e.message : String(e)}`.slice(0, 500) }] };
    }
    const checked = tool.output.parse(out);
    return { content: [{ type: 'text', text: JSON.stringify(checked) }], structuredContent: checked };
  });
  return server;
}

module.exports = { SERVER_NAME, ASK_WAIT_MS, MAX_CARDS_PER_PANE, AskError, createAskBroker, createWorkerMcpServer };
