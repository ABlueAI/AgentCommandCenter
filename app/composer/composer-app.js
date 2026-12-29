'use strict';

// S80 part 2, step 3c: the one Composer that main.js holds. It joins, once and in this order, the
// pieces earlier steps built, and adds no check of its own:
//   1. LLM Guard (llm-guard/guard.js createLlmGuard), from the injection detector and the masker the
//      app makes (makeGuard);
//   2. the dispatch core (composer-core.js createComposerCore) on the app's launcher: `launch` is
//      lane-launch.js's launch, so a lane's pane is started by pty-start from main's own request;
//   3. the dispatch connection (composer-wiring.js createComposerWiring), whose pipe serves only
//      createDispatchMcpServer(core, caller);
//   4. the write route's own listener (write-wiring.js createWriteWiring, S80 part 2b), whose pipe
//      answers a lane worker's PreToolUse hook from the core's onWorkerWrite, and nothing else;
//   5. the workers' own "ask" listener (ask-wiring.js createAskWiring, S80 part 2b, step 4), whose
//      pipe serves only worker-server.js's one tool, on an ask broker that writes to the Composer's
//      event log and shows each question to Blue through onEvent.
//
//   const composer = createComposerApp(deps);
//   composer.start()     builds 1 to 5 the first time, then starts the pipes; resolves
//                        { ok: true, pipeName } or { ok: false, reason, detail }
//   composer.openPane(id), closePane(id), mcpConfig(input)   the wiring's, once started
//   composer.openLaneWriter(id), closeLaneWriter(id)   the write route's: a lane pane's write token
//                        and the two names for its environment (write-wiring.js openPane), and its
//                        revoke when the pane ends. start() answers ok only once both listeners are
//                        up; if the write route's can't open, the dispatch listener is stopped again
//                        and start() refuses with the write route's reason, so no lane can start
//                        whose writes can't be checked
//   composer.openLaneAsker(id), closeLaneAsker(id), workerMcpConfig(input)   the ask listener's: a lane
//                        pane's worker token (ask-wiring.js openPane), its revoke when the pane ends
//                        (which also closes its open questions), and the lane's `--mcp-config`. start()
//                        answers ok only once this listener is up too; if it can't open, the other two
//                        are stopped again and start() refuses with its reason
//   composer.answerQuestion(questionId, text)   Blue's own answer on a worker's question card (the
//                        broker's answer); before start() it is refused, never thrown
//   composer.status()    { state, reason, wiring? } for the status line and the tests
//   composer.watchStatus()  'on' while the lane watch's timer runs, else 'off' (step 4, below)
//   composer.onPaneState(paneId, state)   a lane pane's new state (lane-pane-calls.js stateChange), fed
//                        to the core; before the build there is no core and no lane, so it is ignored.
//                        A throw or a rejected delivery is named in the log, never thrown to the caller
//   composer.retryDetector(), detectorStatus()   S93's "Try again" button (its own IPC, step 5); one
//                        reload at a time, and a throw is answered { ok: false, reason }
//   composer.approve(input)   Blue's own click on the plan card (main.js's composer-approve, its own
//                        fixed IPC call): { caller_id, plan_id, lane_id, kind } checked here, then the
//                        core's approve; answers { ok: true } or { ok: false, code, reason }, never throws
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
//   paneCalls            { write, status, readReceipt | lastMessage }, the calls on a running pane
//                        (adapters.js); null until part 2's step 4, so start() refuses until then
//   launch, mintSessionId, fencedRoles, repos, buildMode, sleep, notify, onEvent, onNotDelivered,
//   worktreeOf           as createComposerCore takes them
//   watchTimer           { set(fn, ms) -> handle, clear(handle) }, main's timer for the lane watch
//                        (S80 part 2, step 4): once started, the core's tickWatch() runs every
//                        WATCH_TICK_MS, one tick at a time, so a receipt that never arrived (V4a) and a
//                        long run (V4d) reach Blue. Without it the watch never ticks, and start() says
//                        so in Logs. The file keeps no timer of its own: main passes it in.

const { createComposerCore } = require('./composer-core');
const { createComposerWiring } = require('./composer-wiring');
const { createWriteWiring } = require('./write-wiring');
const { createAskWiring } = require('./ask-wiring');
const { createAskBroker } = require('./worker-server');
const { createDispatchMcpServer } = require('./dispatch-server');
const { sliceWhole } = require('../slice-whole');
const { schemas: { Id } } = require('./contracts');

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

  let built = null; // { guard, composer, wiring } once the build has passed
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
        fencedRoles: d.fencedRoles,
        repos: d.repos,
        buildMode: d.buildMode,
        sleep: d.sleep,
        onEvent: d.onEvent,
        onNotDelivered: d.onNotDelivered,
      };
      if (typeof pc.readReceipt === 'function') coreDeps.readReceipt = pc.readReceipt;
      else coreDeps.lastMessage = pc.lastMessage;
      if (safePhrase) coreDeps.safePhrase = safePhrase;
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
      const writes = createWriteWiring({
        net: d.net,
        onWorkerWrite: (paneId, file) => composer.core.onWorkerWrite(paneId, file),
        log,
        platform: d.platform,
        socketDir: d.socketDir,
        randomBytes: d.randomBytes,
      });
      const broker = createAskBroker({ log: ev.log, onEvent: d.onEvent });
      const asks = createAskWiring({
        net: d.net,
        broker,
        log,
        platform: d.platform,
        socketDir: d.socketDir,
        randomBytes: d.randomBytes,
        now: d.now,
      });
      built = { guard, composer, wiring, writes, broker, asks };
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
    if (!r || !r.ok) return r;
    const w = await built.writes.start();
    if (!w || !w.ok) {
      log(`[composer] the dispatch listener is stopped again: the write route's listener did not open (${(w && w.detail) || 'no reason'})`);
      try { await built.wiring.stop(); } catch (e) { log(`[composer] the dispatch listener could not be stopped (${why(e)})`); }
      return w || { ok: false, reason: 'write_route_not_listening', detail: 'no answer' };
    }
    const a = await built.asks.start();
    if (!a || !a.ok) {
      log(`[composer] the dispatch listener and the write route are stopped again: the workers' ask listener did not open (${(a && a.detail) || 'no reason'})`);
      const stopped = await Promise.allSettled([built.writes.stop(), built.wiring.stop()]);
      for (const x of stopped) if (x.status === 'rejected') log(`[composer] a listener could not be stopped (${why(x.reason)})`);
      return a || { ok: false, reason: 'ask_not_listening', detail: 'no answer' };
    }
    startWatch();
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
  const APPROVE_KEYS = ['caller_id', 'plan_id', 'lane_id', 'kind'];
  function approve(input) {
    const no = (code, why2) => {
      log(`[composer] an approval was refused (${code})`);
      return { ok: false, code, reason: why2 };
    };
    if (!built) return no('not_started', reason || 'the Composer is not started');
    const a = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!a || Object.keys(a).some((k) => !APPROVE_KEYS.includes(k))) return no('bad_approval', 'an approval takes caller_id, plan_id, lane_id and kind only');
    if (!Id.safeParse(a.caller_id).success) return no('bad_approval', 'the approval names no Composer pane');
    if (!Id.safeParse(a.plan_id).success) return no('bad_approval', 'the approval names no plan');
    const laneId = a.lane_id === undefined ? null : a.lane_id;
    if (laneId !== null && !Id.safeParse(laneId).success) return no('bad_approval', 'the approval\'s lane is not a lane id');
    if (a.kind !== 'start' && a.kind !== 'max') return no('bad_approval', 'an approval is start or max');
    if (a.kind === 'max' && laneId === null) return no('bad_approval', 'Opus 5.5 at max is approved for one lane at a time');
    try {
      built.composer.core.approve({ caller_id: a.caller_id, plan_id: a.plan_id, lane_id: laneId, kind: a.kind });
    } catch (e) {
      return no(typeof (e && e.code) === 'string' ? sliceWhole(e.code, 40) : 'approve_failed', why(e));
    }
    return { ok: true };
  }

  const needBuilt = (name) => {
    if (!built) throw new Error(`composer app: ${name} before start() (${reason || 'not started'})`);
    return built.wiring;
  };

  return {
    start,
    openPane: (id) => (built ? built.wiring.openPane(id) : { ok: false, reason: 'dispatch_not_listening', detail: reason || 'the Composer is not started' }),
    closePane: (id) => (built ? built.wiring.closePane(id) : false),
    openLaneWriter: (id) => (built ? built.writes.openPane(id) : { ok: false, reason: 'write_route_not_listening', detail: reason || 'the Composer is not started' }),
    closeLaneWriter: (id) => (built ? built.writes.closePane(id) : false),
    openLaneAsker: (id) => (built ? built.asks.openPane(id) : { ok: false, reason: 'ask_not_listening', detail: reason || 'the Composer is not started' }),
    closeLaneAsker: (id) => (built ? built.asks.closePane(id) : false),
    workerMcpConfig: (input) => {
      if (!built) throw new Error(`composer app: workerMcpConfig before start() (${reason || 'not started'})`);
      return built.asks.mcpConfig(input);
    },
    answerQuestion: (questionId, text) => {
      if (!built) return { ok: false, reason: reason || 'the Composer is not started' };
      try { return built.broker.answer(questionId, text); } catch (e) { return { ok: false, reason: why(e) }; }
    },
    mcpConfig: (input) => needBuilt('mcpConfig').mcpConfig(input),
    stop: async () => {
      stopWatch();
      if (!built) return;
      // Both are stopped even when one throws; the first throw is passed on.
      const results = await Promise.allSettled([built.asks.stop(), built.writes.stop(), built.wiring.stop()]);
      const bad = results.find((x) => x.status === 'rejected');
      if (bad) throw bad.reason;
    },
    watchStatus: () => (watchHandle !== null ? 'on' : 'off'),
    tickWatch: tick,
    status: () => (built ? { state, reason, wiring: built.wiring.status(), writes: built.writes.status(), asks: built.asks.status() } : { state, reason }),
    core: () => (built ? built.composer.core : null),
    onPaneState,
    approve,
    retryDetector,
    detectorStatus: () => (built ? built.composer.detectorStatus() : { state: 'not_started', reason }),
  };
}

module.exports = { createComposerApp, REASONS, WATCH_TICK_MS };
