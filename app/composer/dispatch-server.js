'use strict';

// S77: the real dispatch server (docs/COMPOSER-V1.md "V4"; contracts in contracts.js and
// docs/COMPOSER-CONTRACTS.md). The Composer's only way to act.
//
// Three parts, all in the main process:
//   createTokenRegistry()      a per-pane token: the caller's identity comes from the token its shim
//                              presented on the named pipe (dispatch-pipe.js), never from a tool
//                              argument (every tool's input schema is strict, so a caller field is
//                              refused before any handler runs)
//   createDispatchCore(deps)   every check, blocking, before anything happens: pause, model rule,
//                              injection guard, tier, lane check, the 3-agent count, the build
//                              mode's limits (S95), the launcher's
//                              guards (inside the adapter's launch), the checked send path
//                              (send-path.js) and the write check that stops a lane
//   createDispatchMcpServer(core, caller)  the eight tools, registered with the MCP SDK from the
//                              same schemas as the stand-in server, answering for one caller
//
// What only Blue does never has a tool: approving "start", approving Opus 5.5 at max, the safe
// phrase (S79), Resume all, answering a permission prompt, ending a process. Those are the core's
// app-only methods (approve, resumeAll), called from the app's own UI, never from a pane.
//
// deps for createDispatchCore:
//   log                 the event log (event-log.js): { append }
//   adapters            { claude, codex }: six-call adapters (adapters.js)
//   repos()             the repository names on the rail; anything else is unknown_repo
//   buildMode(repo)     S95: the repository's build mode in force, as build-mode.js effectiveMode()
//                       returns it (the app reads its store and passes the clock). Read before every
//                       start; if it throws or answers anything else, no lane starts
//                       (build_mode_unreadable), never the last mode read.
//   sendPath            createSendPath(...) (send-path.js)
//   phraseGate(plan_id, lane_id)  optional, S79's: true when Blue typed the phrase for this lane,
//                       'unavailable' or { unavailable: reason } when the check can't run; absent
//                       means Tier 3 is refused. It only looks: the approval is used up by
//   phraseUsed(plan_id, lane_id)  S79's, called once a Tier 3 start went through, or as a Tier 3
//                       re-brief is sent (one approval covers one lane, once).
//                       safe-phrase.js dispatchHooks() makes both.
//   worktreeOf(pane_id) optional: the pane's worktree folder, to read a worker's absolute write path
//   sleep(ms), now()    the clock (setTimeout and Date in the app; fakes in the tests)
//   randomId()          a short lower-case hex id (crypto in the app)
//   onEvent(event)      optional: tells the brain tab (S81) about plans, approvals and red nodes
//   watch               optional (S78): createLaneWatch() (lane-watch.js); one is made on the core's
//                       clock when absent. It counts failed turns (V3a), notices a receipt that never
//                       arrived (V4a), the long run (V4d), failed tries and a usage stop (V7)

const { sliceWhole } = require('../slice-whole');
const crypto = require('crypto');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const contracts = require('./contracts');
const policy = require('./dispatch-policy');
const { SendError } = require('./send-path');
const { createLaneWatch } = require('./lane-watch');
const spotlight = require('../spotlight');
const buildModeLib = require('../build-mode');
const codexReview = require('./codex-review');
const { receiptMark } = require('./claim-check');

const SERVER_NAME = 'mako-dispatch';
const WAIT_POLL_MS = 500;
const TAINT_SOURCES = ['worker', 'receipt', 'web'];

class Refused extends Error {
  constructor(code, reason) {
    super(reason || contracts.REFUSAL_CODES[code]);
    this.code = code;
  }
}
const refuseWith = (r) => { throw new Refused(r.code, r.reason); };
const check = (r) => { if (r) refuseWith(r); };

// ---------------------------------------------------------------------------------------------
// Tokens

const TOKEN_RE = /^[0-9a-f]{64}$/;

function createTokenRegistry(options) {
  const randomBytes = (options && options.randomBytes) || crypto.randomBytes;
  // onRevoke(caller_id): ends that caller's live connection (dispatch-pipe dropCaller), so a revoked
  // token stops working at once, not only for new connections.
  const onRevoke = options && typeof options.onRevoke === 'function' ? options.onRevoke : null;
  const dropped = (id) => { if (onRevoke) { try { onRevoke(id); } catch { /* the token is gone either way */ } } };
  const byHash = new Map(); // sha256(token) -> identity
  const hash = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
  return {
    // identity: { caller_id, role } — the caller_id is an Id the app chose (the Composer pane's id)
    mint(identity) {
      if (!identity || !contracts.schemas.Id.safeParse(identity.caller_id).success) throw new TypeError('a token needs a caller_id');
      const token = randomBytes(32).toString('hex');
      byHash.set(hash(token), Object.freeze({ caller_id: identity.caller_id, role: identity.role || 'composer' }));
      return token;
    },
    resolve(token) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
      return byHash.get(hash(token)) || null;
    },
    revoke(token) {
      if (typeof token !== 'string') return;
      const id = byHash.get(hash(token));
      byHash.delete(hash(token));
      if (id) dropped(id.caller_id);
    },
    revokeCaller(callerId) {
      for (const [h, id] of byHash) if (id.caller_id === callerId) byHash.delete(h);
      dropped(callerId);
    },
    size: () => byHash.size,
  };
}

// ---------------------------------------------------------------------------------------------
// The core

function createDispatchCore(deps) {
  const d = deps || {};
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('dispatch core needs the event log');
  if (!d.adapters || !d.adapters.claude) throw new TypeError('dispatch core needs the Claude adapter');
  if (!d.sendPath || typeof d.sendPath.send !== 'function') throw new TypeError('dispatch core needs the checked send path');
  // onEvent is required: it is how a partial pause, an unrecorded receipt or a stopped lane reaches
  // Blue (the brain tab, or the app's error log until S81 draws it).
  for (const n of ['repos', 'sleep', 'onEvent']) if (typeof d[n] !== 'function') throw new TypeError(`dispatch core needs ${n}`);
  // S79: a phrase check with no way to use its approval up would leave every approval live for its
  // 10 minutes, so a second Tier 3 re-brief could reuse it. The two come together (dispatchHooks).
  if (typeof d.phraseGate === 'function' && typeof d.phraseUsed !== 'function') throw new TypeError('dispatch core needs phraseUsed with phraseGate');
  // S78: a queued brief is delivered only under the V3a checks, so the core drives the queue.
  for (const n of ['deliverQueued', 'dropQueued', 'isQueued', 'queuedPanes']) if (typeof d.sendPath[n] !== 'function') throw new TypeError(`dispatch core needs the send path's ${n}`);
  // S95: no core without the build mode, so no start can skip its limits.
  if (typeof d.buildMode !== 'function') throw new TypeError('dispatch core needs buildMode');
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const randomId = typeof d.randomId === 'function' ? d.randomId : () => crypto.randomBytes(6).toString('hex');
  const onEvent = (e) => { try { d.onEvent(e); } catch { /* the UI is told best effort; the log holds the record */ } };
  const iso = () => now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const watch = d.watch || createLaneWatch({ now });

  let tick = 0; // orders taint and approvals: an approval counts only if newer than the taint
  let paused = false;
  let pausedSince = null;
  const callers = new Map(); // caller_id -> { plans: Map, panes: Set, taint: { source, tick } | null }
  const panes = new Map(); // pane_id -> { caller_id, plan_id, lane_id, task_id, lane, provider }
  const approvals = new Map(); // `${plan}\0${lane}` -> { start?: tick, max?: tick }
  const stopped = new Set(); // pane ids stopped by the write check
  const failTicks = new Map(); // pane_id -> tick of the lane's latest counted failure (V3a)
  const codexSeen = new Map(); // S83: Codex review pane -> { state, final, retry, card }: tickWatch polls it
  const claimMarks = new Map(); // S91: pane -> the last claim-check mark sent, so each change is told once
  const queuedAtFailTick = new Map(); // pane_id -> the lane's latest failure tick when its brief was queued

  function callerState(id) {
    if (!callers.has(id)) callers.set(id, { plans: new Map(), panes: new Set(), taint: null });
    return callers.get(id);
  }
  const adapterFor = (provider) => {
    const a = d.adapters[provider];
    if (!a) throw new Refused('not_built', `no ${provider} adapter`);
    return a;
  };
  function ownPane(caller, paneId) {
    const p = panes.get(paneId);
    if (!p || p.caller_id !== caller) throw new Refused('unknown_pane');
    return p;
  }
  function record(event) {
    const res = d.log.append(event);
    return res && res.ok === true ? null : ((res && res.reason) || 'no answer from the event log');
  }
  function taintCtx(caller, planId, laneId, kind) {
    const c = callerState(caller);
    const a = approvals.get(`${planId}\u0000${laneId}`) || {};
    if (!c.taint) return { tainted: false };
    return { tainted: true, taintSource: `a ${c.taint.source}`, approvedSinceTaint: typeof a[kind] === 'number' && a[kind] > c.taint.tick };
  }
  // A pane whose status can't be read is 'unknown', which every guard treats as running: it counts
  // toward the 3-agent cap and the lane check and holds the lanes waiting for it. Never 'gone'.
  async function liveState(p) {
    try {
      const st = await adapterFor(p.provider).status(p.pane_id);
      return st && typeof st.state === 'string' ? st.state : 'unknown';
    } catch { return 'unknown'; }
  }
  async function runningLanes(filter) {
    const out = [];
    for (const p of panes.values()) {
      if (!filter(p)) continue;
      if ((await liveState(p)) !== 'gone') out.push(p);
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // The tools. Each takes (caller, args already checked against the input schema).

  // S79: the phrase approval for a lane is used up once its Tier 3 start went through, and as its
  // Tier 3 re-brief is sent (before the send's first await, like the start approval, so two
  // re-briefs in flight can't share it). A failure to use it up is logged and leaves nothing open:
  // the approval also expires by itself.
  // Returns false when it threw: a start (already launched) warns; a re-brief is refused instead,
  // so a live approval is never left open by it.
  function usePhrase(planId, laneId) {
    if (typeof d.phraseUsed !== 'function') return true;
    try { d.phraseUsed(planId, laneId); return true; } catch (e) {
      const code = e && typeof e.code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(e.code) ? ` [${e.code}]` : '';
      onEvent({ type: 'warning', plan_id: planId, lane_id: laneId, warnings: [`the safe-phrase approval could not be marked used${code}; it expires by itself`] });
      return false;
    }
  }

  // S95: the repository's build mode, read fresh before every start (an end date may have passed
  // since the last one). A mode that can't be read starts nothing; a stored mode the store couldn't
  // read or didn't know comes back as steady with a notice (build-mode.js), which Blue is shown.
  function checkBuildMode(plan, lane, runningInRepo) {
    let eff;
    try { eff = d.buildMode(plan.repo); } catch (e) {
      throw new Refused('build_mode_unreadable', `the build mode for ${plan.repo} could not be read: ${e && e.message ? sliceWhole(String(e.message), 200) : sliceWhole(String(e), 200)}`);
    }
    if (!eff || typeof eff !== 'object' || !buildModeLib.MODE_IDS.includes(eff.mode) || eff.limits !== buildModeLib.MODES[eff.mode]) {
      throw new Refused('build_mode_unreadable', `the build mode for ${plan.repo} gave no mode Mako knows`);
    }
    if (eff.notice) onEvent({ type: 'warning', plan_id: plan.plan_id, lane_id: lane.lane_id, warnings: [sliceWhole(String(eff.notice), 300)] });
    for (const r of [buildModeLib.laneLimit(eff, runningInRepo), buildModeLib.buildAheadLimit(eff, lane.build_ahead_depth), buildModeLib.bundleLimit(eff, lane.issues)]) {
      if (r) throw new Refused('build_mode_limit', r.reason);
    }
  }

  async function startPane(caller, args) {
      const plan = callerState(caller).plans.get(args.plan_id);
      if (!plan) throw new Refused('unknown_plan');
      const lane = plan.lanes.get(args.lane_id);
      if (!lane) throw new Refused('unknown_plan', `plan ${args.plan_id} has no lane ${args.lane_id}`);
      if (paused) throw new Refused('paused', `Pause all is on since ${pausedSince}`);
      if (!plan.lane_check.ok) throw new Refused('lane_conflict', 'the plan\'s lane check found lanes writing the same files; Blue edits the plan first');
      const key = `${plan.plan_id}\u0000${lane.lane_id}`;
      const a = approvals.get(key) || {};
      check(policy.modelRule(lane, { max: typeof a.max === 'number' }));
      check(policy.injectionGuard(lane.tier, taintCtx(caller, plan.plan_id, lane.lane_id, 'start')));
      check(policy.tierGate(lane, { approvals: { start: typeof a.start === 'number' }, phraseGate: typeof d.phraseGate === 'function' ? () => d.phraseGate(plan.plan_id, lane.lane_id) : undefined }));
      if (plan.started.has(lane.lane_id)) throw new Refused('lane_conflict', `lane ${lane.lane_id} was already started (pane ${plan.started.get(lane.lane_id)})`);
      const unfinished = [];
      for (const after of lane.after || []) {
        const paneId = plan.started.get(after);
        if (!paneId) { unfinished.push(after); continue; }
        const s = await liveState(panes.get(paneId));
        if (s !== 'turn_ended' && s !== 'gone') unfinished.push(after); // its files stay held by the running-lanes check below
      }
      const running = await runningLanes((p) => p.repo === plan.repo);
      check(policy.runtimeLaneConflict(lane, running.map((p) => p.lane), unfinished));
      check(policy.agentCap(running.filter((p) => p.task_id === plan.task_id).length));
      checkBuildMode(plan, lane, running.length);
      const adapter = adapterFor(lane.provider);
      // S83 (V6): a Codex lane is the read-only review lane. Its brief is built here from the lane as
      // Blue saw it on the plan card, and goes in when it starts; send_brief never reaches it.
      const codex = lane.provider === 'codex';
      let startOpts;
      if (codex) {
        check(policy.codexLane(lane));
        try { startOpts = { brief: codexReview.buildReviewBrief(lane) }; } catch (e) { throw new Refused('invalid_arguments', e && e.message ? e.message : String(e)); }
      }
      if (paused) throw new Refused('paused', `Pause all is on since ${pausedSince}`);
      const startedAt = now();
      const since = watch.mark();
      const res = await adapter.start({ task_id: plan.task_id, lane_id: lane.lane_id, repo: plan.repo, provider: lane.provider, model: lane.model, effort: lane.effort, tier: lane.tier }, startOpts);
      approvals.delete(key); // one approval covers one lane, once
      if (lane.tier === 3) usePhrase(plan.plan_id, lane.lane_id);
      plan.started.set(lane.lane_id, res.pane_id);
      panes.set(res.pane_id, { pane_id: res.pane_id, caller_id: caller, plan_id: plan.plan_id, lane_id: lane.lane_id, task_id: plan.task_id, repo: plan.repo, lane, provider: lane.provider });
      callerState(caller).panes.add(res.pane_id);
      if (res.warnings) onEvent({ type: 'warning', pane_id: res.pane_id, warnings: res.warnings });
      if (codex) {
        // The brief went in with the start: its turn is open, so the lane watch counts its receipt
        // once the process ends. The node shows the review card from the start, with what Interrupt
        // and Pause all do to a `codex exec` lane.
        watch.onBriefSent(res.pane_id, startedAt, since);
        codexSeen.set(res.pane_id, { state: null, final: false, retry: false, card: 'running' });
        onEvent({ type: 'codex_review', pane_id: res.pane_id, plan_id: plan.plan_id, lane_id: lane.lane_id, card: codexReview.reviewCard({ lane_id: lane.lane_id, result: null }) });
        // Pause all that came on while the launcher made the pane never reached it, and the review runs
        // from its start: it gets Pause all's Esc now, and Blue is told either way.
        if (paused) {
          let sent = 'it got Pause all\'s Esc';
          try { await adapter.interrupt(res.pane_id); } catch (e) { sent = `Esc not sent (${e && e.message ? e.message : String(e)}); check it by hand`; }
          onEvent({ type: 'warning', pane_id: res.pane_id, warnings: [`${res.pane_id}: the Codex review started while Pause all came on; ${sent}`] });
        }
      }
      return { pane_id: res.pane_id, lane_id: lane.lane_id, state: 'starting', model: lane.model, effort: lane.effort, tier: lane.tier };
    }

  let startChain = Promise.resolve();

  const tools = {
    async propose_plan(caller, args) {
      const rail = new Set(d.repos() || []);
      if (!rail.has(args.repo)) throw new Refused('unknown_repo', `${args.repo} is not on the rail`);
      check(policy.planShape(args.lanes));
      for (const lane of args.lanes) {
        check(policy.modelRule(lane, { max: true })); // refuse Haiku, Fable and unknown models now; max asks at start
        check(policy.sensitivePathTier(lane));
        check(policy.codexLane(lane)); // S83: a Codex lane is read-only review: no files
      }
      const lc = policy.laneCheck(args.lanes);
      const planId = `plan-${randomId()}`;
      callerState(caller).plans.set(planId, { plan_id: planId, task_id: args.task_id, repo: args.repo, lanes: new Map(args.lanes.map((l) => [l.lane_id, l])), lane_check: lc, started: new Map() });
      onEvent({ type: 'plan_proposed', caller_id: caller, plan_id: planId, plan: args, lane_check: lc });
      return { plan_id: planId, task_id: args.task_id, state: 'proposed', lane_check: lc, agent_count: Math.min(args.lanes.length, policy.AGENT_CAP) };
    },

    // One start at a time per core: every check and the launch run in one turn of the chain, so two
    // starts in flight can't both pass the 3-agent count, the lane check or Pause all.
    start_pane(caller, args) {
      const run = startChain.then(() => startPane(caller, args));
      startChain = run.catch(() => {});
      return run;
    },

    async send_brief(caller, args) {
      const p = ownPane(caller, args.pane_id);
      if (p.provider === 'codex') throw new Refused('lane_runs_once', 'a Codex review lane runs once with the brief it started with; propose a new review lane for another brief');
      if (paused) throw new Refused('paused', `Pause all is on since ${pausedSince}`);
      if (stopped.has(p.pane_id)) throw new Refused('write_outside_lane', 'this lane was stopped for writing outside its declared files; Blue decides what happens next');
      // V3a: a lane that failed twice gets no third brief; the one re-brief after a first failure
      // goes in under the lane's own tier (Tier 1 by itself, Tier 2 after Blue's "start", Tier 3
      // after the phrase), and uses that approval up.
      // Every turn is counted before the next brief: a turn that ended and isn't counted yet has its
      // receipt read now; one whose receipt may still be landing holds this brief (receipt_pending).
      await settle(p);
      await deliverCounted(p); // a brief held for that turn goes in first, in order
      if (watch.unsettled(p.pane_id)) throw new Refused('receipt_pending', 'the last turn ended moments ago and its receipt is not in yet; send the brief again in a few seconds');
      check(watch.mayBrief(p.pane_id));
      const rebrief = watch.isRebrief(p.pane_id);
      const key = `${p.plan_id}\u0000${p.lane_id}`;
      if (rebrief && p.lane.tier > 1) {
        // Only a "start" Blue gave after the failure counts for the re-brief.
        const a = approvals.get(key) || {};
        const fresh = typeof a.start === 'number' && a.start > (failTicks.get(p.pane_id) || 0);
        check(policy.tierGate(p.lane, { approvals: { start: fresh }, phraseGate: typeof d.phraseGate === 'function' ? () => d.phraseGate(p.plan_id, p.lane_id) : undefined }));
      }
      const ctx = taintCtx(caller, p.plan_id, p.lane_id, 'start');
      check(policy.injectionGuard(p.lane.tier, ctx));
      const parts = [args.brief, '', 'Done when:', ...args.done_checks.map((c) => `- ${c}`)];
      if (args.blue_words) parts.push('', 'Blue\'s words:', args.blue_words);
      // S94: evidence is the Composer's slice of what workers, receipts or pages said, so it reaches
      // the worker through the Spotlighting marker; a hidden-character notice is a warning to Blue.
      if (args.evidence) parts.push('', 'Evidence:', { untrusted: args.evidence, source: 'brief_evidence' });
      const built = spotlight.buildPrompt(parts);
      if (built.notices.length) onEvent({ type: 'warning', pane_id: p.pane_id, warnings: built.notices });
      // Used up before the send's first await, so two briefs in flight can't both use one approval.
      if ((ctx.tainted || rebrief) && p.lane.tier > 1) approvals.delete(key);
      if (rebrief && p.lane.tier === 3 && !usePhrase(p.plan_id, p.lane_id)) { // S79: the same, for the phrase
        throw new Refused('phrase_check_unavailable', 'the safe-phrase approval could not be marked used, so the re-brief was not sent');
      }
      const sentAt = now();
      const since = watch.mark();
      const failTickBefore = failTicks.get(p.pane_id) || 0;
      const out = await d.sendPath.send(adapterFor(p.provider), p.pane_id, built.text);
      if (out && out.delivery === 'delivered') watch.onBriefSent(p.pane_id, sentAt, since);
      if (out && out.delivery === 'queued_waiting_on_you') queuedAtFailTick.set(p.pane_id, failTickBefore);
      if (rebrief) onEvent({ type: 'rebrief_sent', pane_id: p.pane_id, delivery: out && out.delivery });
      return out;
    },

    async read_status(caller, args) {
      const p = ownPane(caller, args.pane_id);
      return adapterFor(p.provider).status(p.pane_id);
    },

    async wait(caller, args) {
      const list = args.pane_ids.map((id) => ownPane(caller, id));
      const read = () => Promise.all(list.map((p) => adapterFor(p.provider).status(p.pane_id)));
      const first = await read();
      const deadline = now().getTime() + args.timeout_seconds * 1000;
      for (;;) {
        await d.sleep(WAIT_POLL_MS);
        const next = await read();
        if (next.some((s, i) => s.state !== first[i].state)) return { timed_out: false, statuses: next };
        if (now().getTime() >= deadline) return { timed_out: true, statuses: next };
      }
    },

    async interrupt(caller, args) {
      const p = ownPane(caller, args.pane_id);
      // A turn ended by Esc is not a failed turn (V3a). Marked before the Esc, so the Stop it causes
      // can't be counted first; undone when the Esc could not be sent.
      // S83: a `codex exec` review may ignore the Esc and run on, so its turn is not excused: the
      // long-run warning and its receipt still count (the card says what Esc does to it).
      const codex = p.provider === 'codex';
      const was = codex ? null : watch.onInterrupt(p.pane_id);
      try {
        await adapterFor(p.provider).interrupt(p.pane_id); // Esc only; the adapter has no kill
      } catch (e) {
        if (!codex) watch.undoInterrupt(p.pane_id, was);
        throw e;
      }
      return { pane_id: p.pane_id, sent: 'esc' };
    },

    async pause_all() {
      const problem = await pauseAll('phrase');
      if (problem) onEvent({ type: 'warning', warnings: [problem] });
      return { paused: true, since: pausedSince };
    },

    async read_receipt(caller, args) {
      const p = ownPane(caller, args.pane_id);
      // A Codex pane's state is read first: once it has ended its exit file is whole, so the receipt
      // read after it sees the end, and the lane watch never counts a 'none' on an ended turn.
      if (p.provider === 'codex') await syncCodex(p);
      const r = await adapterFor(p.provider).receipt(p.pane_id);
      // What a worker wrote now enters the Composer's turn: until Blue speaks again, nothing above
      // Tier 1 starts or is re-briefed without his approval.
      noteInput(caller, 'receipt');
      afterReceipt(p, r);
      await deliverCounted(p); // this read may have counted the turn a queued brief was held for
      const { warnings, why, review_card, ...out } = r; // eslint-disable-line no-unused-vars
      // S94: hidden characters in a worker's receipt are stripped before the Composer reads it
      // (resultText, resultStructured); their count reaches Blue as a warning, never dropped.
      const { pane_id: _pane, receipt_state: _state, ...workerText } = out; // eslint-disable-line no-unused-vars
      const hidden = spotlight.hiddenNotice(JSON.stringify(workerText), 'receipt');
      if (hidden) onEvent({ type: 'warning', pane_id: p.pane_id, warnings: [hidden] });
      return out;
    },
  };

  async function pauseAll(by) {
    if (!paused) {
      paused = true;
      pausedSince = iso();
      const why = record({ kind: 'pause', by });
      if (why) onEvent({ type: 'warning', warnings: [`pause not recorded: ${why}`] });
    }
    // Every working pane gets Esc; panes waiting on Blue stay as they are; nothing is killed.
    const failures = [];
    for (const p of panes.values()) {
      const st = await liveState(p);
      if (st === 'unknown') { failures.push(`${p.pane_id}: its state can't be read, so it got no Esc; check it by hand`); continue; }
      if (st !== 'working') continue;
      // A turn Pause all ends is not a failed turn (V3a); a Codex review's isn't excused (see interrupt).
      const codex = p.provider === 'codex';
      const was = codex ? null : watch.onInterrupt(p.pane_id);
      try { await adapterFor(p.provider).interrupt(p.pane_id); } catch (e) {
        if (!codex) watch.undoInterrupt(p.pane_id, was); // no Esc went in: the turn runs on and still counts
        failures.push(`${p.pane_id}: ${e && e.message ? e.message : String(e)}`);
      }
    }
    return failures.length ? `Esc not sent to ${failures.join('; ')}` : null;
  }

  function noteInput(caller, source) {
    const c = callerState(caller);
    if (source === 'blue') { c.taint = null; return; }
    if (!TAINT_SOURCES.includes(source)) throw new TypeError(`unknown input source ${source}`);
    c.taint = { source, tick: ++tick };
  }

  // Reads and counts the receipt of a pane whose turn has ended and isn't counted yet (V3a, V4a).
  // A read that throws is Mako's own read error, never charged to the worker.
  async function settle(p) {
    if (!watch.unsettled(p.pane_id)) return;
    let r;
    try { r = await adapterFor(p.provider).receipt(p.pane_id); } catch (e) {
      r = { receipt_state: 'unreadable', why: 'read_error', reason: sliceWhole(`the receipt could not be read (${e && e.message ? e.message : e})`, 300) };
    }
    afterReceipt(p, r);
  }

  // A receipt read, whichever path read it: warnings and lane-watch signals reach Blue, and a Codex
  // review lane's findings card goes to the brain tab (Blue's screen, never the Composer's turn).
  // Returns the signals.
  function afterReceipt(p, r) {
    if (r.warnings) onEvent({ type: 'warning', pane_id: p.pane_id, warnings: r.warnings });
    const sigs = watch.onReceipt(p.pane_id, asWatched(r));
    for (const sig of sigs) signal(sig);
    // S91 (V4c): the receipt's check against git and CI marks the node (red on a mismatch, amber
    // when a part couldn't be checked, with the reason), told to the brain tab when it changes.
    if (r.claim_check) {
      const mark = receiptMark(r.claim_check);
      const key = `${mark.tone}|${mark.text}`;
      if (claimMarks.get(p.pane_id) !== key) {
        claimMarks.set(p.pane_id, key);
        onEvent({ type: 'claim_check', pane_id: p.pane_id, plan_id: p.plan_id, lane_id: p.lane_id, mark, claim_check: r.claim_check });
      }
    }
    if (p.provider === 'codex' && r.review_card) {
      // The card goes to Blue when it changes, not on every read; a read error leaves it running and
      // is read again at the next tick.
      const seen = codexSeen.get(p.pane_id);
      const state = r.review_card.state;
      if (seen) seen.retry = r.why === 'read_error';
      if (seen && state !== 'running') seen.final = true;
      // A final card never goes back to running (a read error on a re-read keeps the result shown).
      if (!seen || (seen.card !== state && !(seen.final && state === 'running'))) {
        if (seen) seen.card = state;
        onEvent({ type: 'codex_review', pane_id: p.pane_id, plan_id: p.plan_id, lane_id: p.lane_id, card: r.review_card });
      }
    }
    return sigs;
  }

  // Feeds the lane watch a Codex review pane's state when it changed (Codex has no pane-status hooks).
  async function syncCodex(p) {
    const seen = codexSeen.get(p.pane_id);
    if (!seen) return { changed: false, state: null };
    const st = await liveState(p);
    if (st === seen.state) return { changed: false, state: st };
    seen.state = st;
    watch.onState(p.pane_id, st);
    return { changed: true, state: st };
  }

  // S83: Codex has no pane-status hooks, so tickWatch reads each review pane's state (from its exit
  // file) and feeds the lane watch; once the process has ended or the pane is gone, the receipt is
  // read and the card goes to Blue once. Returns the signals.
  async function pollCodex() {
    const out = [];
    for (const [paneId, seen] of codexSeen) {
      if (seen.final && (seen.state === 'turn_ended' || seen.state === 'gone') && !watch.unsettled(paneId)) continue;
      const p = panes.get(paneId);
      if (!p) continue;
      // The state is fed to the lane watch even once the card is final (read_receipt may have read it
      // first), so the turn's end is seen. Once ended, the receipt is read on a change, after a read
      // error, while the card still says running, or while the lane watch hasn't counted the turn.
      const { changed, state: st } = await syncCodex(p);
      if (st !== 'turn_ended' && st !== 'gone') continue;
      // An ended turn the lane watch hasn't counted (the receipt was read while it still said working)
      // is read again, so a failed review is always counted; the card isn't sent twice.
      const uncounted = watch.unsettled(paneId);
      if (seen.final && !uncounted) continue;
      // Otherwise read again on a change, after a read error, or while the card still says running.
      if (!changed && !seen.retry && seen.card !== 'running' && !uncounted) continue;
      let r;
      try { r = await adapterFor(p.provider).receipt(paneId); } catch (e) {
        r = { receipt_state: 'unreadable', why: 'read_error', reason: sliceWhole(`the receipt could not be read (${e && e.message ? e.message : e})`, 300) };
      }
      out.push(...afterReceipt(p, r));
    }
    return out;
  }

  // Delivers a pane's queued brief once its turn has ended, under the same V3a checks as a brief
  // sent now: the turn that just ended is counted first (held while its receipt may still land;
  // tickWatch delivers it once counted), and a brief queued before a failure was known is dropped
  // visibly, so the Composer decides the re-brief through send_brief and its tier gate.
  async function deliverHeld(p, state) {
    const id = p.pane_id;
    if (state === 'turn_ended' && d.sendPath.isQueued(id)) {
      await settle(p);
      if (watch.unsettled(id)) return null;
      const refusal = watch.mayBrief(id);
      if (refusal) { queuedAtFailTick.delete(id); return d.sendPath.dropQueued(id, `${contracts.REFUSAL_CODES[refusal.code]} (${refusal.reason})`); }
      // A failure counted since it was queued (the tick only grows, so a done receipt that ends the
      // episode doesn't look like one).
      if ((failTicks.get(id) || 0) !== (queuedAtFailTick.get(id) || 0)) {
        queuedAtFailTick.delete(id);
        return d.sendPath.dropQueued(id, 'the turn before it failed while it waited; a re-brief goes through send_brief again');
      }
    }
    const at = now();
    const since = watch.mark();
    const res = await d.sendPath.deliverQueued(id, state);
    if (res && res.delivery === 'delivered') { queuedAtFailTick.delete(id); watch.onBriefSent(id, at, since); }
    return res;
  }

  // A brief held for a turn that is now counted goes in, whichever path counted it (read_receipt,
  // send_brief or the timer), as long as the pane's turn is still over.
  async function deliverCounted(p) {
    if (watch.unsettled(p.pane_id) || paused || stopped.has(p.pane_id) || !d.sendPath.isQueued(p.pane_id)) return null;
    const st = await liveState(p);
    return st === 'turn_ended' ? deliverHeld(p, st) : null;
  }

  // The adapter's receipt answer (receipt_state) as the lane watch reads it (state).
  const asWatched = (r) => ({ state: r && r.receipt_state, receipt: r && r.receipt, reason: r && r.reason, why: r && r.why });

  // A lane-watch signal reaches Blue: the brain tab (onEvent), and, for a lane that failed twice,
  // a state record in the event log, so the red node survives a restart.
  function signal(sig) {
    if (!sig) return;
    if (sig.type === 'rebrief_allowed' || sig.type === 'lane_failed') failTicks.set(sig.pane_id, ++tick);
    // S83: a Codex review lane is never re-briefed (lane_runs_once); its red card already says what failed.
    if (sig.type === 'rebrief_allowed' && panes.has(sig.pane_id) && panes.get(sig.pane_id).provider === 'codex') return;
    if (sig.type === 'lane_failed') {
      const p = panes.get(sig.pane_id);
      const why = p ? record({ kind: 'state', task_id: p.task_id, lane_id: p.lane_id, pane_id: sig.pane_id, to: 'needs_you',
        reason: sliceWhole(`lane failed twice, no third brief: ${sig.reason}`, 300) }) : 'no lane owns this pane';
      if (why) sig = { ...sig, problems: [`lane failure not recorded: ${why}`] };
    }
    onEvent(sig);
  }

  // handle(caller, name, args) -> { ok: output } | { refusal: { code, message } }
  async function handle(caller, name, args) {
    const tool = contracts.TOOLS[name];
    if (!tool || !tools[name]) return { refusal: { code: 'invalid_arguments', message: `no tool ${sliceWhole(String(name), 60)}` } };
    const parsed = tool.input.safeParse(args === undefined ? {} : args);
    if (!parsed.success) return refusalOf(name, args, 'invalid_arguments', contracts.describeIssues(parsed.error));
    try {
      const out = await tools[name](caller, parsed.data);
      const checked = tool.output.safeParse(out);
      if (!checked.success) throw new Error(`the ${name} answer did not fit its contract: ${contracts.describeIssues(checked.error)}`);
      return { ok: checked.data };
    } catch (e) {
      if (e instanceof Refused || e instanceof SendError || (e && e.name === 'AdapterError' && e.code in contracts.REFUSAL_CODES)) {
        return refusalOf(name, parsed.data, e.code, e.message, e.recorded === true);
      }
      throw e; // a bug, not a refusal: the MCP layer turns it into a visible tool error
    }
  }

  function refusalOf(name, args, code, detail, recorded) {
    const base = contracts.REFUSAL_CODES[code];
    const message = sliceWhole(detail && detail !== base ? `${base} (${detail})` : base, 500);
    const paneId = args && typeof args.pane_id === 'string' && contracts.schemas.Id.safeParse(args.pane_id).success ? args.pane_id : undefined;
    if (recorded) return { refusal: { code, message } }; // the send path or adapter already logged it
    const why = record({ kind: 'refusal', tool: name, ...(paneId ? { pane_id: paneId } : {}), code, message });
    return { refusal: { code, message: why ? sliceWhole(`${message} (refusal not recorded: ${why})`, 500) : message } };
  }

  // -------------------------------------------------------------------------------------------
  // App-only methods (the app's UI and hooks; never reachable from a pane)

  return {
    handle,
    noteInput,
    // Blue's own click: "start" (one lane, or every lane of the plan with lane_id null) or "max"
    // (Opus 5.5 at max for that lane).
    approve({ caller_id: caller, plan_id: planId, lane_id: laneId, kind }) {
      if (kind !== 'start' && kind !== 'max') throw new TypeError('approve: kind is start or max');
      const plan = callerState(caller).plans.get(planId);
      if (!plan) throw new Refused('unknown_plan');
      const ids = laneId ? [laneId] : [...plan.lanes.keys()];
      for (const id of ids) {
        if (!plan.lanes.has(id)) throw new Refused('unknown_plan', `no lane ${id}`);
        const key = `${planId}\u0000${id}`;
        approvals.set(key, { ...(approvals.get(key) || {}), [kind]: ++tick });
      }
      onEvent({ type: 'approved', caller_id: caller, plan_id: planId, lanes: ids, kind });
    },
    pauseAll: (by) => pauseAll(by === 'phrase' ? 'phrase' : 'button'),
    // Resume all also delivers the briefs held during the pause: a pane whose turn ended while
    // paused (Pause all's own Esc ends it) reports no further state change, so waiting for one would
    // hold its brief forever.
    async resumeAll(by) {
      if (!paused) return { problem: null, delivered: [] };
      paused = false;
      pausedSince = null;
      const problem = record({ kind: 'resume', by: by === 'phrase' ? 'phrase' : 'button' });
      const delivered = [];
      const held = typeof d.sendPath.queuedPanes === 'function' ? d.sendPath.queuedPanes() : [];
      for (const paneId of held) {
        const p = panes.get(paneId);
        if (!p || stopped.has(paneId)) continue;
        delivered.push(await deliverHeld(p, await liveState(p)));
      }
      if (problem) onEvent({ type: 'warning', warnings: [`resume not recorded: ${problem}`] });
      return { problem, delivered };
    },
    isPaused: () => paused,
    // A pane's state changed (pane-status): deliver a queued brief once its turn has ended.
    // Nothing queued is typed while Pause all is on (it waits for a state change after Resume all)
    // or into a stopped lane (its brief is dropped visibly when the lane stops).
    onPaneState(paneId, state) {
      if (panes.has(paneId)) watch.onState(paneId, state);
      if (stopped.has(paneId)) return Promise.resolve(null);
      if (paused) return Promise.resolve(null);
      const p = panes.get(paneId);
      if (!p) return Promise.resolve(d.sendPath.deliverQueued(paneId, state));
      return deliverHeld(p, state);
    },
    // S78, on a timer (S80 wires it): reads the receipt of a pane idle past the grace time without
    // one ("receipt not received", V4a), and gives the long-run warning (V4d). Signals go to Blue
    // through onEvent; nothing is typed, stopped or ended. Returns the signals, for the tests.
    async tickWatch() {
      const out = [];
      for (const sig of watch.tick()) {
        if (sig.type !== 'receipt_due') { signal(sig); out.push(sig); continue; }
        const p = panes.get(sig.pane_id);
        if (!p) continue;
        let r;
        try { r = await adapterFor(p.provider).receipt(p.pane_id); } catch (e) {
          r = { receipt_state: 'unreadable', why: 'read_error', reason: sliceWhole(`the receipt could not be read (${e && e.message ? e.message : e})`, 300) };
        }
        out.push(...afterReceipt(p, r));
      }
      out.push(...await pollCodex());
      // Any brief still held for a turn that is now counted goes in (a safety net for every path).
      for (const id of d.sendPath.queuedPanes()) {
        const p = panes.get(id);
        if (p) await deliverCounted(p);
      }
      return out;
    },
    // S78 (V7): a worker's tool call failed or succeeded (its PostToolUse hooks; S80 wires them).
    onToolResult(paneId, ok) {
      if (!panes.has(paneId)) return null;
      const sig = watch.onToolResult(paneId, ok === true);
      signal(sig);
      return sig;
    },
    // S78 (V7): a usage stop with its reset time: the node shows "waiting for reset at HH:MM".
    onUsageLimit(paneId, resetAt) {
      if (!panes.has(paneId)) return null;
      const sig = watch.onUsageLimit(paneId, resetAt);
      signal(sig);
      return sig;
    },
    laneView: (paneId) => watch.view(paneId),
    // A worker is about to write `file` (its PreToolUse hook). Refused writes stop the lane: Esc,
    // a refusal and a state record in the log, and a red node with the reason.
    async onWorkerWrite(paneId, file) {
      const p = panes.get(paneId);
      if (!p) return { allowed: false, code: 'unknown_pane', reason: 'no lane owns this pane' };
      if (stopped.has(paneId)) return { allowed: false, code: 'write_outside_lane', reason: 'the lane is stopped' };
      const rel = toLanePath(typeof d.worktreeOf === 'function' ? d.worktreeOf(paneId) : null, file);
      const r = rel === null
        ? { code: 'write_outside_lane', reason: `${sliceWhole(String(file), 200)} is outside the lane's worktree` }
        : policy.writeCheck(p.lane, rel);
      if (!r) return { allowed: true };
      stopped.add(paneId);
      if (typeof d.sendPath.dropQueued === 'function') d.sendPath.dropQueued(paneId, 'the lane was stopped for writing outside its declared files');
      let escProblem = null;
      try { await adapterFor(p.provider).interrupt(paneId); } catch (e) { escProblem = e && e.message ? e.message : String(e); }
      // A state record, not a refusal record: no dispatch tool made this call, the worker did.
      const problems = [record({ kind: 'state', task_id: p.task_id, lane_id: p.lane_id, pane_id: paneId, to: 'needs_you',
        reason: sliceWhole(`lane stopped (${r.code}): ${r.reason}`, 300) })].filter((x) => x).map((x) => `stop not recorded: ${x}`);
      if (escProblem) problems.push(`Esc not sent: ${escProblem}`);
      onEvent({ type: 'lane_stopped', pane_id: paneId, code: r.code, reason: r.reason, problems });
      return { allowed: false, code: r.code, reason: r.reason, ...(problems.length ? { problems } : {}) };
    },
    // The callers' plans and panes, for the brain tab.
    snapshot: () => ({ paused, paused_since: pausedSince, panes: [...panes.values()].map(({ lane, ...p }) => ({ ...p, tier: lane.tier })) }), // eslint-disable-line no-unused-vars
  };
}

// A worker's write path, relative to its worktree, or null when it is outside (or can't be placed).
function toLanePath(worktree, file) {
  if (typeof file !== 'string' || file === '' || file.length > 1000) return null;
  const win = /^[A-Za-z]:[\\/]/.test(file) || /^\\\\/.test(file) || (worktree && /^[A-Za-z]:[\\/]/.test(worktree));
  const P = win ? path.win32 : path.posix;
  if (!P.isAbsolute(file)) return file;
  if (!worktree || !P.isAbsolute(worktree)) return null;
  const rel = P.relative(win ? worktree.toLowerCase() : worktree, win ? file.toLowerCase() : file);
  if (rel === '' || rel.startsWith('..') || P.isAbsolute(rel)) return null;
  return rel;
}

// ---------------------------------------------------------------------------------------------
// The MCP layer: one server per connection, answering for the caller its token named.

// S94: the text the Composer model reads for read_receipt goes through the Spotlighting marker
// (app/spotlight.js). A receipt's own text (test commands and summaries, open questions, claims, and
// an unreadable receipt's reason, which can quote it) is a worker's, so it sits datamarked inside a
// tagged block; the pane id and receipt state are Mako's own. Which of the text and
// structuredContent Claude Code puts in the model's context isn't documented (not verified), so
// structuredContent's worker text is marked too, as far as its schema allows: hidden characters
// stripped and datamarked (both keep or shorten the length, so every field still fits; a field left
// empty says so). Every other tool's answer is Mako's own state and is sent as plain JSON.
function resultText(name, ok) {
  if (name !== 'read_receipt') return JSON.stringify(ok);
  const { pane_id, receipt_state, ...rest } = ok;
  const parts = [`read_receipt for pane ${pane_id}: receipt_state ${receipt_state}.`];
  if (Object.keys(rest).length) {
    parts.push('The worker\'s text in this answer, as JSON:', { untrusted: JSON.stringify(rest), source: 'receipt' });
  }
  return spotlight.buildPrompt(parts).text;
}
function markText(text) {
  const out = spotlight.datamark(spotlight.stripHidden(text).text);
  return out === '' ? '[only hidden characters]' : out;
}
// A path, and a test command (code), are stripped of hidden characters but not datamarked (a space
// in either is part of it). Stripping can turn a valid path into an invalid one (a hidden character
// between two dots, before a leading slash or after a trailing dot), which would make the answer
// fail its own schema; such a path reads as a fixed placeholder instead.
const PATH_PLACEHOLDER = 'path-with-hidden-characters';
function markPath(file) {
  const out = spotlight.stripHidden(file).text;
  return contracts.schemas.RepoPath.safeParse(out).success ? out : PATH_PLACEHOLDER;
}
function markCode(text) {
  const out = spotlight.stripHidden(text).text;
  return out === '' ? '[only hidden characters]' : out;
}
function resultStructured(name, ok) {
  if (name !== 'read_receipt') return ok;
  const marked = { ...ok };
  if (typeof ok.reason === 'string') marked.reason = markText(ok.reason);
  if (ok.receipt) {
    const r = ok.receipt;
    marked.receipt = {
      ...r,
      files_changed: r.files_changed.map(markPath),
      tests: r.tests.map((t) => ({ ...t, command: markCode(t.command), ...(t.summary === undefined ? {} : { summary: markText(t.summary) }) })),
      open_questions: r.open_questions.map(markText),
      claims: r.claims.map((c) => ({ ...c, text: markText(c.text) })),
    };
  }
  return marked;
}

function createDispatchMcpServer(core, caller) {
  if (!caller || !contracts.schemas.Id.safeParse(caller.caller_id).success) throw new TypeError('a dispatch server needs a caller');
  // S78: a worker's token is for its own "ask" server (worker-server.js), never the dispatch tools.
  if (caller.role === 'worker') throw new TypeError('a worker token never reaches the dispatch server');
  const server = new McpServer({ name: SERVER_NAME, version: String(contracts.CONTRACT_VERSION) });
  for (const name of contracts.TOOL_NAMES) {
    const tool = contracts.TOOLS[name];
    server.registerTool(name, { description: tool.description, inputSchema: tool.input, outputSchema: tool.output }, async (args) => {
      let res;
      try {
        res = await core.handle(caller.caller_id, name, args);
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: sliceWhole(`dispatch server error in ${name}: ${e && e.message ? e.message : String(e)}`, 1000) }] };
      }
      if (res.refusal) {
        const body = contracts.schemas.Refusal.parse(res.refusal);
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ refusal: body }) }] };
      }
      return { content: [{ type: 'text', text: resultText(name, res.ok) }], structuredContent: resultStructured(name, res.ok) };
    });
  }
  return server;
}

module.exports = { SERVER_NAME, createTokenRegistry, createDispatchCore, createDispatchMcpServer, toLanePath, resultText, resultStructured };
