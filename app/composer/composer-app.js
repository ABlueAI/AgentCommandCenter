'use strict';

// S80 part 2, step 3c: the one Composer that main.js holds. It joins, once and in this order, the
// pieces earlier steps built, and adds no check of its own:
//   1. LLM Guard (llm-guard/guard.js createLlmGuard), from the injection detector and the masker the
//      app makes (makeGuard);
//   2. the dispatch core (composer-core.js createComposerCore) on the app's launcher: `launch` is
//      lane-launch.js's launch, so a lane's pane is started by pty-start from main's own request;
//   3. the dispatch connection (composer-wiring.js createComposerWiring), whose pipe serves only
//      createDispatchMcpServer(core, caller).
//
//   const composer = createComposerApp(deps);
//   composer.start()     builds 1 to 3 the first time, then starts the pipe; resolves
//                        { ok: true, pipeName } or { ok: false, reason, detail }
//   composer.openPane(id), closePane(id), mcpConfig(input)   the wiring's, once started
//   composer.status()    { state, reason, wiring? } for the status line and the tests
//   composer.watchStatus()  'on' while the lane watch's timer runs, else 'off' (step 4, below)
//   composer.onPaneState(paneId, state)   a lane pane's new state (lane-pane-calls.js stateChange), fed
//                        to the core; before the build there is no core and no lane, so it is ignored.
//                        A throw or a rejected delivery is named in the log, never thrown to the caller
//   composer.openHeld(input)  S97: Blue opens a worker's held words on the card (main.js's
//                        composer-open-held, its own fixed IPC call): { caller_id, variable_id } checked
//                        here, then the core's openHeld; answers { ok: true, source, content } or
//                        { ok: false, code, reason }, never throws. The words go only to Blue's window,
//                        never to the Composer, and its Logs line names the code only
//   composer.retryDetector(), detectorStatus()   S93's "Try again" button (its own IPC, step 5); one
//                        reload at a time, and a throw is answered { ok: false, reason }
//   composer.workers     S80 part 2c (d): the workers' "ask" listener (worker-wiring.js), its own pipe and
//                        tokens, started with the Composer: openPane(id), closePane(id), mcpConfig(input),
//                        status(); questions() lists the open ones and answer({ question_id, answer }) is Blue's
//                        own click (fields checked here, then worker-server.js answer). Its failure to start is named in Logs and
//                        in workers.status(); the Composer still starts (a worker's ask is then refused).
//   composer.approve(input)   Blue's own click on the plan card (main.js's composer-approve, its own
//                        fixed IPC call): { caller_id, plan_id, lane_id, kind, brief_id? } checked here, then the
//                        core's approve (with a brief_id, approveBrief); answers { ok: true } or { ok: false, code, reason }, never throws
//
// Nothing here runs at Mako's start-up: main.js calls start() only when the Composer pane is about to
// start: composer-pane.js (S80 part 2c; #733 merged without a launch line). A build that fails is named in status() and
// in the log, and the next start() tries the build again; there is no retry loop of its own.
//
// deps (each the app's; the tests pass fakes):
//   net, platform, socketDir, randomBytes, now   for the wiring (net is injected: main.js is the one
//                                                file that loads it, app/no-network-listener.test.js)
//   log(line)            Logs; every failure is named there
//   makeGuard()          returns createLlmGuard(...) for the app's detector and masker
//   getEventLog()        { log, records } of the Composer's event log, or null while it isn't open
//   getSafePhrase()      the app's safe phrase, or null; a throw means it couldn't be opened, so
//                        Tier 3 is refused (no phrase gate) and the reason is logged
//   laneTokens(session_id)  optional: the tokens a lane has used so far, or null (adapters.js)
//   paneCalls            { write, status, readReceipt | lastMessage }, the calls on a running pane
//                        (adapters.js); null until part 2's step 4, so start() refuses until then
//   launch, mintSessionId, fencedRoles, repos, buildMode, sleep, notify, onEvent, onNotDelivered,
//   worktreeOf           as createComposerCore takes them
//   lastState(paneId)    optional: lane-pane-calls.js lastState, for Pause all
//   startPaused()        optional (S80 part 3, pause-link.js startPaused): { since } when the core must
//                        start paused, or null; a throw refuses the build, never an unpaused core
//   watchTimer           { set(fn, ms) -> handle, clear(handle) }, main's timer for the lane watch
//                        (S80 part 2, step 4): once started, the core's tickWatch() runs every
//                        WATCH_TICK_MS, one tick at a time, so a receipt that never arrived (V4a) and a
//                        long run (V4d) reach Blue. Without it the watch never ticks, and start() says
//                        so in Logs. The file keeps no timer of its own: main passes it in.
//   onWorkerQuestion(event)   optional: the ask broker's events only (worker-server.js onEvent), after
//                        onEvent took them, for the toast and the taskbar badge (worker-question-alert.js)

const { createComposerCore } = require('./composer-core');
const { createComposerWiring } = require('./composer-wiring');
const { createDispatchMcpServer } = require('./dispatch-server');
const { createAskBroker } = require('./worker-server');
const { createWorkerWiring } = require('./worker-wiring');
const { VAR_ID_RE } = require('./trust-labels');
const { sliceWhole } = require('../slice-whole');
const { schemas: { Id } } = require('./contracts');
const { BRIEF_ID_RE } = require('./brief-approval');

const REQUIRED = ['log', 'makeGuard', 'getEventLog', 'getSafePhrase', 'launch', 'mintSessionId', 'repos', 'buildMode', 'sleep', 'notify', 'onEvent', 'onNotDelivered'];
const REASONS = Object.freeze({
  pane_calls_not_wired: 'the calls on a running pane (write, status, receipt) are not wired yet',
  event_log_not_open: 'the Composer\'s event log is not open',
  build_failed: 'the Composer could not be built',
});

// The receipt watch's grace time is 15 s (lane-watch.js RECEIPT_GRACE_MS): a tick every 5 s names a
// missing receipt within about 20 s of the turn's end.
const WATCH_TICK_MS = 5000;

const why = (e) => sliceWhole(String((e && e.message) || e || 'error'), 200);

function createComposerApp(deps) {
  const d = deps || {};
  const missing = REQUIRED.filter((n) => typeof d[n] !== 'function');
  if (missing.length) throw new TypeError(`composer app needs ${missing.join(', ')}`);
  if (!d.net || typeof d.net !== 'object') throw new TypeError('composer app needs net');
  if (d.paneCalls !== null && d.paneCalls !== undefined && typeof d.paneCalls !== 'object') throw new TypeError('composer app: paneCalls must be an object or null');
  if (d.watchTimer !== undefined && (!d.watchTimer || typeof d.watchTimer.set !== 'function' || typeof d.watchTimer.clear !== 'function')) {
    throw new TypeError('composer app: watchTimer must have set and clear');
  }
  const log = (line) => { try { d.log(line); } catch { /* status() still names it */ } };
  // onEvent first: when it throws on a question, the ask is refused (its card couldn't be shown) and nothing
  // is announced. Its throw on an answer or an end still clears the announcement. A failed announcement
  // never refuses a question.
  function brokerEvent(event) {
    try { d.onEvent(event); } catch (e) {
      if (event.type === 'worker_question') throw e;
      log(`[composer] a worker's question ended, but the brain tab's side failed (${(e && e.name) || 'error'})`);
    }
    if (typeof d.onWorkerQuestion !== 'function') return;
    try { d.onWorkerQuestion(event); } catch (e) {
      log(`[composer] ${event.type === 'worker_question' ? 'a worker\'s question could not be announced; its card is on the brain tab' : 'the notice of a worker\'s ended question could not be taken away'} (${(e && e.name) || 'error'})`);
    }
  }

  let built = null; // { guard, composer, wiring, broker, workers } once the build has passed
  let state = 'not_started'; // not_started | refused | built
  let reason = null;

  function refuse(code, detail) {
    state = 'refused';
    reason = detail ? `${REASONS[code]}: ${detail}` : REASONS[code];
    log(`[composer] not started: ${reason}`);
    return { ok: false, reason: code, detail: reason };
  }

  function build() {
    const pc = d.paneCalls;
    if (!pc || typeof pc.write !== 'function' || typeof pc.status !== 'function'
      || (typeof pc.readReceipt !== 'function' && typeof pc.lastMessage !== 'function')) {
      return refuse('pane_calls_not_wired');
    }
    let ev;
    try { ev = d.getEventLog(); } catch (e) { return refuse('event_log_not_open', why(e)); }
    if (!ev || !ev.log || typeof ev.log.append !== 'function') return refuse('event_log_not_open');
    let safePhrase = null;
    try { safePhrase = d.getSafePhrase() || null; } catch (e) {
      log(`[composer] the safe phrase could not be read (${why(e)}), so Tier 3 is refused`);
    }
    try {
      const guard = d.makeGuard();
      const coreDeps = {
        log: ev.log,
        records: Array.isArray(ev.records) ? ev.records : [],
        guard,
        notify: d.notify,
        launch: d.launch,
        write: pc.write,
        status: pc.status,
        mintSessionId: d.mintSessionId,
        laneTokens: d.laneTokens,
        fencedRoles: d.fencedRoles,
        repos: d.repos,
        buildMode: d.buildMode,
        sleep: d.sleep,
        openQuestion: d.openQuestion, // optional: dispatch-server.js
        onEvent: d.onEvent,
        onNotDelivered: d.onNotDelivered,
      };
      if (typeof d.lastState === 'function') coreDeps.lastState = d.lastState;
      if (typeof pc.readReceipt === 'function') coreDeps.readReceipt = pc.readReceipt;
      else coreDeps.lastMessage = pc.lastMessage;
      if (safePhrase) coreDeps.safePhrase = safePhrase;
      const startPaused = typeof d.startPaused === 'function' ? d.startPaused() : null;
      if (startPaused) coreDeps.startPaused = startPaused;
      for (const n of ['worktreeOf', 'now']) if (typeof d[n] === 'function') coreDeps[n] = d[n];
      const composer = createComposerCore(coreDeps);
      const wiring = createComposerWiring({
        net: d.net,
        serve: (caller) => createDispatchMcpServer(composer.core, caller),
        log,
        platform: d.platform,
        socketDir: d.socketDir,
        randomBytes: d.randomBytes,
      });
      // The workers' broker logs a `state` record per question, never its text (worker-server.js).
      const broker = createAskBroker({ log: ev.log, onEvent: brokerEvent });
      const workers = createWorkerWiring({ net: d.net, broker, log, platform: d.platform, socketDir: d.socketDir, randomBytes: d.randomBytes, now: d.now });
      built = { guard, composer, wiring, broker, workers };
      state = 'built';
      reason = null;
      return null;
    } catch (e) {
      return refuse('build_failed', why(e));
    }
  }

  // S80 part 2, step 4: the lane watch on main's timer. A tick that is still running when the next is
  // due is not doubled: the next one is skipped. A throw or a rejected tick is named in Logs, and the
  // timer goes on; nothing is retried in between.
  let watchHandle = null;
  let ticking = null;
  function tick() {
    if (ticking || !built) return ticking;
    ticking = Promise.resolve()
      .then(() => built.composer.core.tickWatch())
      .catch((e) => { log(`[composer] the lane watch could not run (${why(e)})`); return null; })
      .finally(() => { ticking = null; });
    return ticking;
  }
  function startWatch() {
    if (watchHandle !== null) return;
    if (!d.watchTimer) { log('[composer] the lane watch has no timer, so a missing receipt or a long run is never named'); return; }
    try { watchHandle = d.watchTimer.set(tick, WATCH_TICK_MS); } catch (e) {
      watchHandle = null;
      log(`[composer] the lane watch's timer could not start (${why(e)})`);
    }
  }
  function stopWatch() {
    if (watchHandle === null) return;
    const h = watchHandle;
    watchHandle = null;
    try { d.watchTimer.clear(h); } catch (e) { log(`[composer] the lane watch's timer could not be cleared (${why(e)})`); }
  }

  async function start() {
    if (!built) {
      const refused = build();
      if (refused) return refused;
    }
    const r = await built.wiring.start();
    if (r && r.ok) {
      startWatch();
      // Its own failure is logged by worker-wiring.js and kept in workers.status().
      try { await built.workers.start(); } catch (e) { log(`[composer] the workers' ask listener could not start (${why(e)})`); }
    }
    return r;
  }

  // S80 part 2, step 5: the warning's "Try again" button (main.js's composer-detector-retry, its own
  // fixed IPC call). Clicks while a reload runs share it, so a held or repeated click starts one
  // reload, never a queue of them; the next click after it ends starts a new one.
  let retrying = null;
  function retryDetector() {
    if (!built) return Promise.resolve({ ok: false, reason: reason || 'the Composer is not started' });
    if (!retrying) {
      retrying = Promise.resolve()
        .then(() => built.composer.retryDetector())
        .catch((e) => ({ ok: false, reason: why(e) }))
        .finally(() => { retrying = null; });
    }
    return retrying;
  }

  // S80 part 2, step 4c: pane-status's state changes for lane panes reach the core, which delivers a
  // queued brief once a lane's turn has ended. main.js calls it from pane-status's publishView, so a
  // failure is logged here and never stops the view reaching the renderer.
  function onPaneState(paneId, state) {
    if (!built) return Promise.resolve(null);
    let p;
    try { p = Promise.resolve(built.composer.core.onPaneState(paneId, state)); } catch (e) { p = Promise.reject(e); }
    return p.catch((e) => { log(`[composer] a pane state could not reach the dispatch core (${why(e)})`); return null; });
  }

  // S80 part 2: Blue's approval from the plan card ("Start" for one lane or the whole plan, or Opus 5.5
  // at max for one lane). The renderer is the trusted window (main.js checks the sender first), but its
  // input is still checked field by field before the core sees it. Opus 5.5 at max needs a lane:
  // Blue approves it one lane at a time, never for a whole plan at once. A refusal is answered and
  // named in Logs by its code only (a plan's text can quote a worker), never thrown to the renderer.
  const APPROVE_KEYS = ['caller_id', 'plan_id', 'lane_id', 'kind', 'brief_id'];
  function approve(input) {
    const no = (code, why2) => {
      log(`[composer] an approval was refused (${code})`);
      return { ok: false, code, reason: why2 };
    };
    if (!built) return no('not_started', reason || 'the Composer is not started');
    const a = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!a || Object.keys(a).some((k) => !APPROVE_KEYS.includes(k))) return no('bad_approval', 'an approval takes caller_id, plan_id, lane_id, kind and brief_id only');
    if (!Id.safeParse(a.caller_id).success) return no('bad_approval', 'the approval names no Composer pane');
    if (!Id.safeParse(a.plan_id).success) return no('bad_approval', 'the approval names no plan');
    const laneId = a.lane_id === undefined ? null : a.lane_id;
    if (laneId !== null && !Id.safeParse(laneId).success) return no('bad_approval', 'the approval\'s lane is not a lane id');
    const brief = a.brief_id;
    if (brief !== undefined && (typeof brief !== 'string' || !BRIEF_ID_RE.test(brief) || a.kind !== 'start' || laneId === null)) return no('bad_approval', 'a brief is approved with start, for one lane, by its fingerprint');
    if (a.kind !== 'start' && a.kind !== 'max') return no('bad_approval', 'an approval is start or max');
    if (a.kind === 'max' && laneId === null) return no('bad_approval', 'Opus 5.5 at max is approved for one lane at a time');
    try {
      if (brief !== undefined) built.composer.core.approveBrief({ caller_id: a.caller_id, plan_id: a.plan_id, lane_id: laneId, brief_id: brief });
      else built.composer.core.approve({ caller_id: a.caller_id, plan_id: a.plan_id, lane_id: laneId, kind: a.kind });
    } catch (e) {
      return no(typeof (e && e.code) === 'string' ? sliceWhole(e.code, 40) : 'approve_failed', why(e));
    }
    return { ok: true };
  }

  // S97: Blue opens a worker's held words (the core's openHeld, app-only). The renderer is the
  // trusted window (main.js checks the sender first), but the two fields are still checked before
  // the core sees them. The words are a worker's own, so they are answered to Blue's window only and
  // never written to Logs: a refusal is named there by its code, never by the words or the id.
  const OPEN_HELD_KEYS = ['caller_id', 'variable_id'];
  function openHeld(input) {
    const no = (code, why2) => {
      log(`[composer] held words could not be opened (${code})`);
      return { ok: false, code, reason: why2 };
    };
    if (!built) return no('not_started', reason || 'the Composer is not started');
    const a = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!a || Object.keys(a).some((k) => !OPEN_HELD_KEYS.includes(k))) return no('bad_request', 'opening held words takes caller_id and variable_id only');
    if (!Id.safeParse(a.caller_id).success) return no('bad_request', 'the request names no Composer pane');
    if (typeof a.variable_id !== 'string' || !VAR_ID_RE.test(a.variable_id)) return no('bad_request', 'the request names no held words');
    let held;
    try {
      held = built.composer.core.openHeld(a.caller_id, a.variable_id);
    } catch (e) {
      return no(typeof (e && e.code) === 'string' ? sliceWhole(e.code, 40) : 'open_failed', why(e));
    }
    if (!held || typeof held.content !== 'string') return no('open_failed', 'the store gave no words for that reference');
    if (typeof held.source !== 'string') return no('open_failed', 'the store gave no source for those words');
    return { ok: true, source: held.source, content: held.content };
  }

  // S80 part 2c (d): Blue's answer to a worker's question (main.js's composer-question-answer, its own
  // fixed IPC call, sender checked first). Only { question_id, answer }; the broker checks the answer
  // against the question's buttons. A refusal is named in Logs by its reason only, never the text.
  const ANSWER_KEYS = ['question_id', 'answer'];
  function answerQuestion(input) {
    const no = (why2) => { log(`[composer] an answer to a worker was refused (${why2})`); return { ok: false, reason: why2 }; };
    if (!built) return no(reason || 'the Composer is not started');
    const a = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!a || Object.keys(a).some((k) => !ANSWER_KEYS.includes(k))) return no('an answer takes question_id and answer only');
    if (typeof a.question_id !== 'string' || !/^[0-9a-z_-]{1,64}$/.test(a.question_id)) return no('the answer names no question');
    if (typeof a.answer !== 'string') return no('an answer is text');
    let r;
    try { r = built.broker.answer(a.question_id, a.answer); } catch (e) { return no(why(e)); }
    if (!r || !r.ok) return no((r && r.reason) || 'refused');
    // The worker had stopped waiting (its wait ran out or was cancelled): the answer closed the card
    // but never reached the worker, so it is not reported as sent.
    if (r.delivered !== true) {
      log(`[composer] an answer to a worker was not delivered (${r.reason || 'the worker was not waiting'})`);
      return { ok: false, delivered: false, reason: r.reason || 'the worker was not waiting' };
    }
    return r;
  }

  // The open questions for the brain tab's cards, each with its lane's name when the core knows the
  // pane, and the listener's state, so "no question" is never confused with "workers can't ask".
  function questions() {
    if (!built) return { state: 'not_started', reason, questions: [] };
    const { state: listener, reason: why2 } = built.workers.status();
    const { panes } = built.composer.core.snapshot();
    const laneOf = (id) => { const p = panes.find((x) => x.pane_id === id); return p ? p.lane_id : null; };
    return { state: listener, reason: why2, questions: built.broker.pending().map((q) => ({ ...q, lane_id: laneOf(q.pane_id) })) };
  }

  const needBuilt = (name) => {
    if (!built) throw new Error(`composer app: ${name} before start() (${reason || 'not started'})`);
    return built.wiring;
  };

  return {
    start,
    openPane: (id) => (built ? built.wiring.openPane(id) : { ok: false, reason: 'dispatch_not_listening', detail: reason || 'the Composer is not started' }),
    closePane: (id) => (built ? built.wiring.closePane(id) : false),
    mcpConfig: (input) => needBuilt('mcpConfig').mcpConfig(input),
    stop: async () => { stopWatch(); if (built) { try { await built.wiring.stop(); } finally { await built.workers.stop(); } } },
    workers: {
      openPane: (id) => (built ? built.workers.openPane(id) : { ok: false, reason: 'ask_not_listening', detail: reason || 'the Composer is not started' }),
      closePane: (id) => (built ? built.workers.closePane(id) : false),
      mcpConfig: (input) => { if (!built) throw new Error(`composer app: workers.mcpConfig before start() (${reason || 'not started'})`); return built.workers.mcpConfig(input); },
      status: () => (built ? built.workers.status() : { state: 'not_started', reason }),
      questions,
      answer: answerQuestion,
    },
    watchStatus: () => (watchHandle !== null ? 'on' : 'off'),
    tickWatch: tick,
    status: () => (built ? { state, reason, wiring: built.wiring.status() } : { state, reason }),
    openHeld,
    core: () => (built ? built.composer.core : null),
    onPaneState,
    approve,
    briefWaits: (scope) => !!built && built.composer.core.briefWaits(scope),
    retryDetector,
    detectorStatus: () => (built ? built.composer.detectorStatus() : { state: 'not_started', reason }),
  };
}

module.exports = { createComposerApp, REASONS, WATCH_TICK_MS };
