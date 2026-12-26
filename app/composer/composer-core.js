'use strict';

// S80 part 2, step 3a: the dispatch core the Composer pane talks to, built from the app's launcher
// (PLAN-1.1.md row S80: "wires the adapters to the launcher and feeds the core Blue's approvals,
// pane states and workers' PreToolUse writes"; docs/COMPOSER-CONTRACTS.md, "Dispatch server and its
// checks (S77)").
//
//   createComposerCore(deps) -> { core, adapters, sendPath, retryDetector, detectorStatus }
//
// It joins the pieces earlier rows built, and adds no check of its own:
//   - the Claude adapter (adapters.js) on the app's launch, write and status calls, wrapped in LLM
//     Guard where it is made (llm-guard/guard.js guardAdapter; guard-wiring.test.js reads this file);
//   - the checked send path (send-path.js), the one retry loop for a brief (no second one here);
//   - the dispatch core (dispatch-server.js createDispatchCore), fed the safe phrase's hooks
//     (safe-phrase.js dispatchHooks) for Tier 3, the build mode and the repositories on the rail.
//
// Pause all: the adapter and the send path ask the core's own pause. Before the core exists, and if
// the core can't answer, both count it as paused, so nothing resumes or presses Enter on a broken check.
//
// Not wired here (🤖 builder's decision, S80 part 2): the Codex adapter. S83's review lane is wired
// only after S80's session checks on Blue's PC that `codex exec --sandbox read-only` refuses a planted
// file write and a planted network call (docs/COMPOSER-CONTRACTS.md, "The Codex review lane (S83,
// V6)"); until then the core answers a Codex lane with `not_built`, its existing refusal.
//
// deps (every function is the app's; the tests pass fakes):
//   log, records         the Composer's event log (event-log.js) and its read-back's records
//   guard                createLlmGuard(...) (llm-guard/guard.js): checkIncoming, maskOutgoing,
//                        retryDetector, detectorStatus
//   notify(event)        how a flag, a mask or a refusal of LLM Guard reaches Blue
//   launch, write, status  the launcher's calls, as adapters.js describes them
//   readReceipt          optional (S78, step 4 of part 2): receipt-store.js read(); else lastMessage
//   lastMessage          the Stop hook's last message for a pane (needed while readReceipt is absent)
//   mintSessionId()      crypto.randomUUID in the app
//   fencedRoles          Set of fenced role names (main.js FENCED_ROLES)
//   safePhrase           optional: the app's createSafePhrase(...) instance; absent means Tier 3 is
//                        refused (no phraseGate) and no Tier 3 lane is resumed
//   repos, buildMode, worktreeOf, sleep, now, randomId, onEvent  as createDispatchCore takes them
//   onNotDelivered(info) the red "brief not delivered" node (send-path.js)
//   composerPaneCalls    optional (S80 part 2c (f)): { write, status } on the Composer pane itself,
//                        for the wake notice (wake-path.js); absent, each notice is refused not_wired

const { createClaudeAdapter } = require('./adapters');
const { guardAdapter } = require('./llm-guard/guard');
const { createSendPath } = require('./send-path');
const { createWakePath } = require('./wake-path');
const { createDispatchCore } = require('./dispatch-server');
const { dispatchHooks } = require('./safe-phrase');

const REQUIRED = ['notify', 'launch', 'write', 'status', 'mintSessionId', 'repos', 'buildMode', 'sleep', 'onEvent', 'onNotDelivered'];

function createComposerCore(deps) {
  const d = deps || {};
  const missing = REQUIRED.filter((n) => typeof d[n] !== 'function');
  if (missing.length) throw new TypeError(`composer core needs ${missing.join(', ')}`);
  if (typeof d.readReceipt !== 'function' && typeof d.lastMessage !== 'function') throw new TypeError('composer core needs readReceipt or lastMessage');
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('composer core needs the event log');
  if (!d.guard || typeof d.guard.retryDetector !== 'function' || typeof d.guard.detectorStatus !== 'function') {
    throw new TypeError('composer core needs LLM Guard with retryDetector and detectorStatus');
  }
  if (d.safePhrase !== undefined && d.safePhrase !== null && (typeof d.safePhrase.gate !== 'function' || typeof d.safePhrase.use !== 'function' || typeof d.safePhrase.available !== 'function')) {
    throw new TypeError('composer core: safePhrase must be the app\'s safe phrase (gate, use, available)');
  }

  let core = null;
  const isPaused = () => {
    if (!core) return true;
    try { return core.isPaused() !== false; } catch { return true; }
  };
  const hooks = d.safePhrase ? dispatchHooks(d.safePhrase) : null;

  const adapterDeps = {
    log: d.log,
    records: Array.isArray(d.records) ? d.records : [],
    launch: d.launch,
    write: d.write,
    status: d.status,
    mintSessionId: d.mintSessionId,
    fencedRoles: d.fencedRoles instanceof Set ? d.fencedRoles : new Set(),
    isPaused,
  };
  if (typeof d.readReceipt === 'function') adapterDeps.readReceipt = d.readReceipt;
  else adapterDeps.lastMessage = d.lastMessage;
  if (hooks) {
    adapterDeps.phraseCheckAvailable = hooks.phraseCheckAvailable;
    adapterDeps.usePhraseApproval = hooks.usePhraseApproval;
  }
  const claude = guardAdapter(createClaudeAdapter(adapterDeps), d.guard, d.notify);

  const sendPath = createSendPath({ write: d.write, sleep: d.sleep, log: d.log, onNotDelivered: d.onNotDelivered, isPaused });

  const coreDeps = {
    log: d.log,
    adapters: { claude },
    repos: d.repos,
    buildMode: d.buildMode,
    sendPath,
    sleep: d.sleep,
    onEvent: d.onEvent,
  };
  for (const n of ['now', 'randomId', 'worktreeOf']) if (typeof d[n] === 'function') coreDeps[n] = d[n];
  // S80 part 2c (f): the wake notice's own send path, once the app gives the Composer pane's write
  // and state (composerPaneCalls: { write, status }); until then the core refuses each notice visibly.
  if (d.composerPaneCalls) {
    const cp = d.composerPaneCalls;
    if (typeof cp.write !== 'function' || typeof cp.status !== 'function') throw new TypeError('composer core: composerPaneCalls needs write and status');
    coreDeps.wake = createWakePath({ write: cp.write, status: cp.status, sleep: d.sleep, log: d.log, onNotDelivered: d.onNotDelivered, isPaused });
  }
  if (hooks) {
    coreDeps.phraseGate = hooks.phraseGate;
    coreDeps.phraseUsed = hooks.phraseUsed;
  }
  core = createDispatchCore(coreDeps);

  return {
    core,
    adapters: Object.freeze({ claude }),
    sendPath,
    // S93's "Try again" button calls this through its own fixed IPC call (part 2, step 5), never
    // by the name a warning's action carries.
    retryDetector: () => d.guard.retryDetector(),
    detectorStatus: () => d.guard.detectorStatus(),
  };
}

module.exports = { createComposerCore };
