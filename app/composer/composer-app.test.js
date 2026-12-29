'use strict';
// Run: node app/composer/composer-app.test.js
//
// S80 part 2, step 3c: createComposerApp (composer-app.js), the one Composer main.js holds. Its
// refusals before anything is built, a build that runs once, and, end to end, the real shim reaching
// the real dispatch core through the real pipe: the Composer pane's pause_all pauses that core.
// The real event log, LLM Guard (with a fake detector, no model), core and wiring; fake panes.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const contracts = require('./contracts');
const { SERVER_NAME } = require('./dispatch-server');
const { createComposerApp, REASONS, WATCH_TICK_MS } = require('./composer-app');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { createEventLog } = require('./event-log');
const buildMode = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function throws(fn) { try { fn(); return false; } catch { return true; } }
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
}

const SHIM = path.join(__dirname, 'dispatch-shim.js');
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/bin/node';
const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-composer-app-'));
let cases = 0;

function fakeDetector() {
  return {
    status() { return { state: 'ready', reason: null }; },
    async reload() {},
    async load() {},
    async classify(inputs) {
      return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false }));
    },
  };
}

function rig(o = {}) {
  const dir = path.join(tmp, `case-${++cases}`);
  const log = createEventLog({ dir });
  const logs = [];
  const counts = { guards: 0, eventLogReads: 0 };
  const deps = {
    net, platform: PLATFORM, socketDir: dir,
    log: (l) => logs.push(l),
    makeGuard: () => { counts.guards++; return createLlmGuard({ detector: fakeDetector(), masker: createSecretMasker() }); },
    getEventLog: () => { counts.eventLogReads++; return { log, records: log.readBack().records }; },
    getSafePhrase: () => null,
    paneCalls: { write: () => ({ ok: true }), status: () => null, lastMessage: () => undefined },
    launch: async () => ({ ok: false, reason: 'no panes in this test' }),
    mintSessionId: () => '00000000-0000-4000-8000-000000000001',
    fencedRoles: new Set(['web-scout']),
    repos: () => ['AgentCommandCenter'],
    buildMode: () => buildMode.effectiveMode({ mode: 'steady' }, new Date('2026-12-24T12:00:00Z')),
    sleep: async () => {},
    notify: () => {},
    onEvent: () => {},
    onNotDelivered: () => {},
    ...o,
  };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete deps[k];
  return { deps, logs, counts };
}

async function main() {
  process.stdout.write('What it needs\n');
  for (const n of ['log', 'makeGuard', 'getEventLog', 'getSafePhrase', 'launch', 'mintSessionId', 'repos', 'buildMode', 'sleep', 'notify', 'onEvent', 'onNotDelivered', 'net']) {
    assert(throws(() => createComposerApp(rig({ [n]: undefined }).deps)), `no Composer without ${n}`);
  }
  assert(throws(() => createComposerApp(rig({ paneCalls: 'write' }).deps)), 'paneCalls must be an object or null');
  const quiet = rig();
  createComposerApp(quiet.deps);
  assert(quiet.counts.guards === 0 && quiet.counts.eventLogReads === 0, 'making it builds nothing and reads nothing (nothing runs at Mako\'s start-up)');

  process.stdout.write('Refusals before anything is built\n');
  const noPanes = rig({ paneCalls: null });
  const c1 = createComposerApp(noPanes.deps);
  const r1 = await c1.start();
  assert(r1.ok === false && r1.reason === 'pane_calls_not_wired' && r1.detail === REASONS.pane_calls_not_wired, 'without the pane calls it refuses with its reason');
  assert(noPanes.counts.guards === 0, 'and builds no guard');
  assert(noPanes.logs.some((l) => l.startsWith('[composer] not started: ') && l.includes(REASONS.pane_calls_not_wired)), 'the refusal is in Logs');
  assert(c1.status().state === 'refused' && c1.core() === null, 'status says refused, and there is no core');
  const o1 = c1.openPane('composer-1');
  assert(o1.ok === false && o1.reason === 'dispatch_not_listening', 'no pane token before start()');
  assert(throws(() => c1.mcpConfig({ nodePath: NODE, shimPath: SHIM })), 'no --mcp-config before start()');
  const rd = await c1.retryDetector();
  assert(rd.ok === false, 'Try again before start() answers that the Composer is not started');
  assert(rig({ paneCalls: { write: () => {}, status: () => null } }) && (await createComposerApp(rig({ paneCalls: { write: () => {}, status: () => null } }).deps).start()).reason === 'pane_calls_not_wired',
    'pane calls with no receipt read are not wired either');

  const noLog = rig({ getEventLog: () => null });
  const r2 = await createComposerApp(noLog.deps).start();
  assert(r2.ok === false && r2.reason === 'event_log_not_open', 'an event log that is not open refuses');
  const throwLog = rig({ getEventLog: () => { throw new Error('lease held by another Mako'); } });
  const r3 = await createComposerApp(throwLog.deps).start();
  assert(r3.ok === false && r3.reason === 'event_log_not_open' && /lease held by another Mako/.test(r3.detail), 'an event log that throws refuses, naming why');

  const badGuard = rig({ makeGuard: () => { throw new Error('the detector script is missing'); } });
  const c4 = createComposerApp(badGuard.deps);
  const r4 = await c4.start();
  assert(r4.ok === false && r4.reason === 'build_failed' && /the detector script is missing/.test(r4.detail), 'a guard that can\'t be made refuses, naming why');
  const r4b = await c4.start();
  assert(r4b.ok === false && badGuard.logs.filter((l) => l.includes('not started')).length === 2, 'the next start() tries the build again, once, with no loop of its own');

  const phraseThrows = rig({ getSafePhrase: () => { throw new Error('the safe phrase could not be opened'); } });
  const c5 = createComposerApp(phraseThrows.deps);
  const r5 = await c5.start();
  assert(r5.ok === true, 'a safe phrase that can\'t be read doesn\'t stop the Composer');
  assert(phraseThrows.logs.some((l) => /safe phrase could not be read.*Tier 3 is refused/.test(l)), 'and Logs say Tier 3 is refused');
  await c5.stop();

  process.stdout.write('Built once, end to end through the pipe\n');
  const live = rig();
  const c = createComposerApp(live.deps);
  const [s1, s2] = await Promise.all([c.start(), c.start()]);
  assert(s1.ok && s2.ok && s1.pipeName === s2.pipeName, 'start() twice opens one listener');
  assert(live.counts.guards === 1, 'LLM Guard is made once');
  assert(c.status().state === 'built' && c.status().wiring.state === 'listening', 'status says built and listening');
  assert(c.core() && typeof c.core().handle === 'function' && c.core().isPaused() === false, 'the core exists and is not paused');
  const pane = c.openPane('composer-1');
  assert(pane.ok === true && /^[0-9a-f]{64}$/.test(pane.env.MAKO_DISPATCH_PANE_REF), 'the Composer pane gets its token');
  assert(!live.logs.some((l) => l.includes(pane.env.MAKO_DISPATCH_PANE_REF)) && !JSON.stringify(c.status()).includes(pane.env.MAKO_DISPATCH_PANE_REF), 'the token is in no log line and not in status');
  const config = c.mcpConfig({ nodePath: NODE, shimPath: SHIM });
  const srv = config.mcpServers[SERVER_NAME];
  const env = { PATH: process.env.PATH || '' };
  for (const [k, v] of Object.entries(srv.env)) env[k] = String(v).replace(/\$\{MAKO_DISPATCH_PANE_REF\}/g, pane.env.MAKO_DISPATCH_PANE_REF);
  const transport = new StdioClientTransport({ command: process.execPath, args: srv.args, env, stderr: 'pipe' });
  const client = new Client({ name: 'composer-app-test', version: '1' });
  try {
    await withTimeout(client.connect(transport), 8000, 'connect');
    const listed = await client.listTools();
    assert(JSON.stringify(listed.tools.map((t) => t.name)) === JSON.stringify(contracts.TOOL_NAMES), 'the pane sees the eight dispatch tools');
    const res = await withTimeout(client.callTool({ name: 'pause_all', arguments: {} }), 8000, 'pause_all');
    assert(!res.isError, 'pause_all is answered');
    assert(c.core().isPaused() === true, 'the Composer\'s pause_all paused this app\'s own core (the pipe serves the real core)');
  } finally {
    try { await client.close(); } catch { /* already closed */ }
  }
  assert(c.closePane('composer-1') === true && c.openPane('composer-1').ok === true, 'a closed pane can be opened again with a new token');
  await c.stop();
  assert(c.status().wiring.state === 'stopped', 'stop() closes the listener');

  process.stdout.write('Try again: one reload at a time\n');
  let reloads = 0;
  let release = null;
  let failNext = false;
  const slow = fakeDetector();
  slow.reload = () => { reloads++; if (failNext) return Promise.reject(new Error('the model file is missing')); return new Promise((resolve) => { release = resolve; }); };
  const retryRig = rig({ makeGuard: () => createLlmGuard({ detector: slow, masker: createSecretMasker() }) });
  const cr = createComposerApp(retryRig.deps);
  assert((await cr.start()).ok === true, 'built for the Try again case');
  const p1 = cr.retryDetector();
  const p2 = cr.retryDetector();
  await new Promise((r) => setImmediate(r));
  assert(reloads === 1, 'two clicks while a reload runs start one reload');
  release();
  const [a1, a2] = await Promise.all([p1, p2]);
  assert(a1.ok === true && a2.ok === true, 'both clicks hear the one answer');
  failNext = true;
  const a3 = await cr.retryDetector();
  assert(reloads === 2 && a3.ok === false && /the model file is missing/.test(a3.reason), 'the next click after it ends reloads again, and a failed reload names why');
  await cr.stop();
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(/\nhandleTrustedIpc\('composer-detector-retry', \(\) => composerApp\.retryDetector\(\)\);\n/.test(mainSrc), 'main.js: Try again is its own fixed, sender-checked IPC call, with no argument');
  assert(/\nhandleTrustedIpc\('composer-detector-status', \(\) => composerApp\.detectorStatus\(\)\);\n/.test(mainSrc), 'main.js: the warning\'s state too');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(/composerDetectorRetry: \(\) => ipcRenderer\.invoke\('composer-detector-retry'\),/.test(preloadSrc), 'preload.js passes no argument to it');

  process.stdout.write('Pane states reach the core (step 4c)\n');
  const early = rig();
  const ce = createComposerApp(early.deps);
  assert((await ce.onPaneState('pty1', 'turn_ended')) === null && early.counts.guards === 0, 'before the build there is no core: a state is ignored and nothing is built');
  const fedRig = rig();
  const cf = createComposerApp(fedRig.deps);
  assert((await cf.start()).ok === true, 'built for the pane-state case');
  const seen = [];
  const realOnPaneState = cf.core().onPaneState;
  cf.core().onPaneState = (id, st) => { seen.push([id, st]); return realOnPaneState(id, st); };
  assert((await cf.onPaneState('pty7', 'turn_ended')) === null && seen.length === 1 && seen[0][0] === 'pty7' && seen[0][1] === 'turn_ended', 'once built, the state goes to the core\'s onPaneState as given');
  cf.core().onPaneState = () => { throw new Error('core broke'); };
  assert((await cf.onPaneState('pty7', 'working')) === null && fedRig.logs.some((l) => l === '[composer] a pane state could not reach the dispatch core (core broke)'), 'a throw is named in Logs and never reaches the caller');
  cf.core().onPaneState = () => Promise.reject(new Error('delivery broke'));
  assert((await cf.onPaneState('pty7', 'turn_ended')) === null && fedRig.logs.some((l) => l.includes('(delivery broke)')), 'a rejected delivery is named in Logs too');
  await cf.stop();
  assert(/const laneChange = lanePaneCalls\.stateChange\(view\);\n\s+if \(laneChange\) composerApp\.onPaneState\(laneChange\.paneId, laneChange\.state\);/.test(mainSrc), 'main.js feeds pane-status\'s published views through stateChange');
  const pub = mainSrc.indexOf('publishView: (view) => {');
  assert(pub !== -1 && mainSrc.indexOf('lanePaneCalls.stateChange(view)', pub) < mainSrc.indexOf('return delivered;', pub), 'inside publishView, before it returns');

  process.stdout.write('Blue\'s approval from the plan card (composer-approve)\n');
  const earlyA = rig();
  const ca0 = createComposerApp(earlyA.deps);
  const a0 = ca0.approve({ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 'l1', kind: 'start' });
  assert(a0.ok === false && a0.code === 'not_started' && earlyA.counts.guards === 0, 'before the build an approval is refused and nothing is built');
  const apRig = rig();
  const ca = createComposerApp(apRig.deps);
  assert((await ca.start()).ok === true, 'built for the approval case');
  const unknown = ca.approve({ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: null, kind: 'start' });
  assert(unknown.ok === false && unknown.code === 'unknown_plan' && apRig.logs.includes('[composer] an approval was refused (unknown_plan)'), 'the real core refuses a plan it never proposed, answered and named in Logs by its code');
  const calls = [];
  ca.core().approve = (x) => { calls.push(x); };
  assert(ca.approve({ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 'l1', kind: 'max' }).ok === true
    && calls.length === 1 && JSON.stringify(calls[0]) === JSON.stringify({ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 'l1', kind: 'max' }), 'a checked approval reaches the core\'s approve as given');
  assert(ca.approve({ caller_id: 'pty1', plan_id: 'plan-abc', kind: 'start' }).ok === true && calls[1].lane_id === null, 'no lane means the whole plan (lane_id null)');
  const bad = [
    [null, 'no input'], [[], 'an array'], [{ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: null, kind: 'start', tier: 3 }, 'an extra field'],
    [{ plan_id: 'plan-abc', lane_id: null, kind: 'start' }, 'no Composer pane'], [{ caller_id: 'PTY 1', plan_id: 'plan-abc', lane_id: null, kind: 'start' }, 'a pane id that is not an id'],
    [{ caller_id: 'pty1', plan_id: '../x', lane_id: null, kind: 'start' }, 'a plan id that is not an id'], [{ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 7, kind: 'start' }, 'a lane that is not an id'],
    [{ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 'l1', kind: 'resume' }, 'a kind other than start or max'],
    [{ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: null, kind: 'max' }, 'Opus 5.5 at max for a whole plan'],
  ];
  for (const [input, what] of bad) {
    const r = ca.approve(input);
    assert(r.ok === false && r.code === 'bad_approval' && typeof r.reason === 'string' && calls.length === 2, `refused before the core: ${what}`);
  }
  ca.core().approve = () => { throw new Error('core broke'); };
  const broke = ca.approve({ caller_id: 'pty1', plan_id: 'plan-abc', lane_id: 'l1', kind: 'start' });
  assert(broke.ok === false && broke.code === 'approve_failed' && broke.reason === 'core broke', 'a throw from the core is answered, never thrown to the renderer');
  await ca.stop();
  assert(/\nhandleTrustedIpc\('composer-approve', \(input\) => composerApp\.approve\(input\)\);\n/.test(mainSrc), 'main.js: the approval is its own fixed, sender-checked IPC call');
  assert(/composerApprove: \(a\) => ipcRenderer\.invoke\('composer-approve', \{\n\s+caller_id: a && a\.caller_id, plan_id: a && a\.plan_id, lane_id: a && a\.lane_id, kind: a && a\.kind,\n\s+\}\),/.test(preloadSrc), 'preload.js sends only the four fields');

  process.stdout.write('The lane watch on main\'s timer (step 4)\n');
  {
    const timers = [];
    const cleared = [];
    const watchTimer = { set: (fn, ms) => { timers.push({ fn, ms }); return `h${timers.length}`; }, clear: (h) => cleared.push(h) };
    assert(throws(() => createComposerApp(rig({ watchTimer: { set: () => {} } }).deps)), 'a watchTimer without clear is refused');
    const w = rig({ watchTimer });
    const cw = createComposerApp(w.deps);
    assert(cw.watchStatus() === 'off' && timers.length === 0, 'no timer before start()');
    const rw = await cw.start();
    assert(rw.ok === true && timers.length === 1 && timers[0].ms === WATCH_TICK_MS && WATCH_TICK_MS === 5000, 'start() sets one timer, every 5 s');
    assert(cw.watchStatus() === 'on', 'watchStatus says on');
    await cw.start();
    assert(timers.length === 1, 'a second start() sets no second timer');
    let ticks = 0;
    let release;
    cw.core().tickWatch = () => { ticks++; return new Promise((r) => { release = r; }); };
    const settle = () => new Promise((r) => setImmediate(r));
    const first = timers[0].fn();
    const again = timers[0].fn();
    await settle();
    assert(ticks === 1 && again === first, 'a tick still running is not doubled');
    release([]);
    await first;
    timers[0].fn();
    await settle();
    assert(ticks === 2, 'the next tick runs once the last one ended');
    release([]);
    await cw.tickWatch();
    cw.core().tickWatch = () => { throw new Error('watch broke'); };
    await timers[0].fn();
    assert(w.logs.some((l) => l === '[composer] the lane watch could not run (watch broke)'), 'a tick that throws is named in Logs');
    cw.core().tickWatch = () => Promise.reject(new Error('read failed'));
    await timers[0].fn();
    assert(w.logs.some((l) => l === '[composer] the lane watch could not run (read failed)'), 'a tick that rejects is named in Logs');
    await cw.stop();
    assert(cleared.length === 1 && cleared[0] === 'h1' && cw.watchStatus() === 'off', 'stop() clears the timer');

    const real = rig({ watchTimer });
    const cr2 = createComposerApp(real.deps);
    await cr2.start();
    const sigs = await timers[timers.length - 1].fn();
    assert(Array.isArray(sigs), 'a tick runs the real core\'s tickWatch and answers its signals');
    await cr2.stop();

    const none = rig();
    const cn = createComposerApp(none.deps);
    await cn.start();
    assert(cn.watchStatus() === 'off' && none.logs.some((l) => l.includes('the lane watch has no timer')), 'without a timer the watch is off, and Logs say so');
    await cn.stop();

    const bad = rig({ watchTimer: { set: () => { throw new Error('no timers'); }, clear: () => {} } });
    const cb = createComposerApp(bad.deps);
    const rb = await cb.start();
    assert(rb.ok === true && cb.watchStatus() === 'off' && bad.logs.some((l) => l.includes("the lane watch's timer could not start (no timers)")), 'a timer that can\'t start is named in Logs');
    await cb.stop();
    assert(/watchTimer: \{\n\s+set: \(fn, ms\) => \{ const h = setInterval\(fn, ms\); if \(h && typeof h\.unref === 'function'\) h\.unref\(\); return h; \},\n\s+clear: \(h\) => clearInterval\(h\),\n\s+\},/.test(mainSrc), 'main.js passes an unref\'d interval as the watch timer');
  }

  // Test review run 1 on #839: the Composer built with the pane calls main.js gives it (a real
  // lane-pane-calls.js with readStore, so readReceipt and no lastMessage) starts, and the receipt read
  // it hands the core is the lane pane calls' own.
  process.stdout.write('Built as main.js builds it\n');
  {
    const { createLanePaneCalls } = require('./lane-pane-calls');
    const reads = [];
    const lpc = createLanePaneCalls({
      writeDirect: () => ({ ok: true }),
      viewFor: () => null,
      readStore: (paneId, since) => { reads.push([paneId, since]); return { ok: false, reason: 'missing' }; },
    });
    assert(typeof lpc.readReceipt === 'function' && lpc.lastMessage === undefined, 'main.js\'s pane calls have readReceipt and no lastMessage');
    const m = rig({ paneCalls: { write: lpc.write, status: lpc.status, readReceipt: lpc.readReceipt } });
    const cm = createComposerApp(m.deps);
    const rm = await cm.start();
    assert(rm.ok === true, `start() succeeds with main.js's pane calls (${JSON.stringify(rm)})`);
    assert(cm.core() !== null, 'and builds the core');
    await cm.stop();
    assert(/paneCalls: \{ write: lanePaneCalls\.write, status: lanePaneCalls\.status, readReceipt: lanePaneCalls\.readReceipt \},/.test(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')), 'main.js passes exactly that shape');
  }

  process.stdout.write('The write route starts and stops with the dispatch listener (S80 part 2b)\n');
  {
    const { spawn } = require('child_process');
    const wh = require('./write-hook');
    const runHook = (env) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'write-hook.js')], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
      let err = '';
      child.stderr.on('data', (x) => { err += x; });
      child.on('close', (code) => resolve({ code, err }));
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a.js', content: '' } }));
    });
    const early = createComposerApp(rig().deps);
    const e1 = early.openLaneWriter('pty7');
    assert(e1.ok === false && e1.reason === 'write_route_not_listening', 'no write token before start()');
    assert(early.closeLaneWriter('pty7') === false, 'and nothing to close');

    const wr = rig();
    const cw2 = createComposerApp(wr.deps);
    assert((await cw2.start()).ok === true, 'start() opens both listeners');
    const st = cw2.status();
    assert(st.wiring.state === 'listening' && st.writes.state === 'listening' && st.writes.pipeName !== st.wiring.pipeName, 'status names both, on two different pipes');
    const w = cw2.openLaneWriter('pty7');
    assert(w.ok === true && w.env[wh.PIPE_ENV] === st.writes.pipeName && /^[0-9a-f]{64}$/.test(w.env[wh.REF_ENV]), 'a lane pane gets the write pipe\'s name and its own token');
    const asked = await runHook(w.env);
    assert(asked.code === 2 && /\[unknown_pane\]/.test(asked.err), 'the real hook reaches the core\'s onWorkerWrite, which refuses a pane no lane owns');
    assert(!JSON.stringify(cw2.status()).includes(w.env[wh.REF_ENV]) && !wr.logs.some((l) => l.includes(w.env[wh.REF_ENV])), 'the token is in no status or log');
    assert(cw2.closeLaneWriter('pty7') === true, 'the pane\'s token is revoked when it ends');
    const after = await runHook(w.env);
    assert(after.code === 2 && /\[write_route_closed\]/.test(after.err), 'and its hook is then refused before the core');
    await cw2.stop();
    assert(cw2.status().wiring.state === 'stopped' && cw2.status().writes.state === 'stopped', 'stop() stops both');

    // Test review run 1 on #917 (pr-test-analyzer, MEDIUM): a worker's absolute Windows path goes
    // through the real hook, the real route and the real core, with worktreeOf from a real
    // lane-pane-calls.js as main.js passes it, and becomes a path inside the lane's worktree.
    {
      const { createLanePaneCalls } = require('./lane-pane-calls');
      const WT = 'C:\\Users\\blue\\mako\\worktrees\\a1b2c3';
      const lpc = createLanePaneCalls({ writeDirect: () => ({ ok: true }), viewFor: () => null });
      const ab = rig({
        paneCalls: { write: lpc.write, status: lpc.status, lastMessage: () => undefined },
        worktreeOf: (paneId) => lpc.worktreeOf(paneId),
        launch: async (req) => { lpc.noteLanePane('pty9', req, { worktree: WT }); return { ok: true, pane_id: 'pty9' }; },
      });
      const ca2 = createComposerApp(ab.deps);
      assert((await ca2.start()).ok === true, 'a Composer with a lane pane\'s worktree starts');
      const pr = await ca2.core().handle('c1', 'propose_plan', { task_id: 'task-w', title: 'A task', repo: 'AgentCommandCenter',
        lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
          files: ['src/a.js'], check: 'tests pass', tier: 1, context: 'the brief' }] });
      assert(pr && pr.ok, `the plan is proposed (${JSON.stringify(pr && pr.refusal)})`);
      const sp = pr && pr.ok ? await ca2.core().handle('c1', 'start_pane', { plan_id: pr.ok.plan_id, lane_id: 'l1' }) : null;
      assert(sp && sp.ok, `the lane starts in pane pty9 (${JSON.stringify(sp && sp.refusal)})`);
      const lw = ca2.openLaneWriter('pty9');
      assert(lw.ok === true, 'the lane pane gets its write token');
      const hook = (file) => new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(__dirname, 'write-hook.js')], { env: { PATH: process.env.PATH, ...lw.env }, stdio: ['pipe', 'pipe', 'pipe'] });
        let err = '';
        child.stderr.on('data', (x) => { err += x; });
        child.on('close', (code) => resolve({ code, err }));
        child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: '' } }));
      });
      const inside = await hook(`${WT}\\src\\a.js`);
      assert(inside.code === 0, `an absolute path inside the worktree, to a declared file, is allowed (${inside.code} ${inside.err.trim()})`);
      const escape = await hook(`${WT}\\..\\other\\src\\a.js`);
      assert(escape.code === 2 && /\[write_outside_lane\]/.test(escape.err), 'a ".." escape out of the worktree is refused');
      await ca2.stop();

      const ab2 = rig({
        paneCalls: { write: lpc.write, status: lpc.status, lastMessage: () => undefined },
        worktreeOf: (paneId) => lpc.worktreeOf(paneId),
        launch: async (req) => { lpc.noteLanePane('pty10', req, { worktree: WT }); return { ok: true, pane_id: 'pty10' }; },
      });
      const ca3 = createComposerApp(ab2.deps);
      await ca3.start();
      const pr3 = await ca3.core().handle('c1', 'propose_plan', { task_id: 'task-x', title: 'A task', repo: 'AgentCommandCenter',
        lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
          files: ['src/a.js'], check: 'tests pass', tier: 1, context: 'the brief' }] });
      await ca3.core().handle('c1', 'start_pane', { plan_id: pr3.ok.plan_id, lane_id: 'l1' });
      const lw3 = ca3.openLaneWriter('pty10');
      lw.env = lw3.env;
      const outside = await hook('C:\\Users\\blue\\elsewhere\\src\\a.js');
      assert(outside.code === 2 && /\[write_outside_lane\]/.test(outside.err), 'an absolute path outside the worktree is refused');
      await ca3.stop();
    }

    // A write route that can't open: the dispatch listener is stopped again and start() refuses.
    let servers = 0;
    const halfNet = {
      ...net,
      createServer: (...args) => {
        servers += 1;
        if (servers === 1) return net.createServer(...args);
        const { EventEmitter } = require('events');
        const srv = new EventEmitter();
        srv.listen = () => { setImmediate(() => srv.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' }))); return srv; };
        srv.close = (cb) => { if (cb) cb(); return srv; };
        return srv;
      },
    };
    const hr = rig({ net: halfNet });
    const ch = createComposerApp(hr.deps);
    const hs = await ch.start();
    assert(hs.ok === false && hs.reason === 'write_route_not_listening' && /EACCES/.test(hs.detail), 'start() refuses with the write route\'s reason');
    assert(ch.status().wiring.state === 'stopped' && ch.watchStatus() === 'off', 'the dispatch listener is stopped again, and no watch runs');
    assert(ch.openPane('composer-1').ok === false && ch.openLaneWriter('pty7').ok === false, 'so neither a Composer pane nor a lane pane gets a token');
    assert(hr.logs.some((l) => /dispatch listener is stopped again: the write route's listener did not open/.test(l)), 'Logs say why');
    await ch.stop();
  }

  process.stdout.write('The workers\' ask listener starts and stops with the other two (S80 part 2b, step 4)\n');
  {
    const aw = require('./ask-wiring');
    const { SERVER_NAME: WORKER_SERVER } = require('./worker-server');
    const early = createComposerApp(rig().deps);
    const e1 = early.openLaneAsker('pty8');
    assert(e1.ok === false && e1.reason === 'ask_not_listening', 'no worker token before start()');
    assert(early.closeLaneAsker('pty8') === false, 'and nothing to close');
    assert(throws(() => early.workerMcpConfig({ nodePath: NODE, shimPath: SHIM })), 'no worker --mcp-config before start()');
    assert(early.answerQuestion('q-1', 'yes').ok === false, 'an answer before start() is refused, not thrown');

    const events = [];
    const ar = rig({ onEvent: (e) => events.push(e) });
    const ca = createComposerApp(ar.deps);
    assert((await ca.start()).ok === true, 'start() opens all three listeners');
    const st = ca.status();
    const pipes = new Set([st.wiring.pipeName, st.writes.pipeName, st.asks.pipeName]);
    assert(st.asks.state === 'listening' && pipes.size === 3, 'status names the ask listener, on a third pipe of its own');
    const cfg = ca.workerMcpConfig({ nodePath: NODE, shimPath: SHIM });
    const srv = cfg.mcpServers[WORKER_SERVER];
    assert(srv && srv.env.MAKO_DISPATCH_PIPE === st.asks.pipeName && srv.env.MAKO_DISPATCH_TOKEN === '${' + aw.ASK_PANE_REF_ENV + '}', 'the lane\'s --mcp-config names the ask pipe and only the pane\'s variable');
    const o = ca.openLaneAsker('pty8');
    assert(o.ok === true && Object.keys(o.env).join() === aw.ASK_PANE_REF_ENV && /^[0-9a-f]{64}$/.test(o.env[aw.ASK_PANE_REF_ENV]), 'a lane pane gets its own worker token, under the one pane-side name');

    // The worker asks through the real shim, as Claude Code would start it from the config.
    const env = { PATH: process.env.PATH || '' };
    for (const [k, v] of Object.entries(srv.env)) env[k] = v.replace(/\$\{([A-Z_]+)\}/g, (_, n) => (o.env[n] || ''));
    const client = new Client({ name: 'composer-app-ask', version: '1' });
    await withTimeout(client.connect(new StdioClientTransport({ command: process.execPath, args: srv.args, env, stderr: 'pipe' })), 8000, 'connect');
    const tools = await withTimeout(client.listTools(), 8000, 'listTools');
    assert(tools.tools.map((t) => t.name).join() === 'ask', 'the worker sees one tool, ask');
    const call = client.callTool({ name: 'ask', arguments: { question: 'Keep the old flag?', options: ['keep', 'drop'] } });
    for (let i = 0; i < 150 && !events.some((e) => e.type === 'worker_question'); i++) await new Promise((r) => setTimeout(r, 20));
    const q = events.find((e) => e.type === 'worker_question');
    assert(q && q.pane_id === 'pty8' && q.question === 'Keep the old flag?', 'the question reaches Blue\'s card through onEvent, for the pane the token names');
    assert(ca.answerQuestion(q.question_id, 'maybe').ok === false, 'an answer that is not one of its buttons is refused');
    const ans = ca.answerQuestion(q.question_id, 'keep');
    assert(ans.ok === true && ans.delivered === true, 'Blue\'s answer is delivered');
    const res = await withTimeout(call, 8000, 'ask');
    assert(res.structuredContent && res.structuredContent.answered === true && res.structuredContent.answer === 'keep', 'and the worker gets it');
    assert(!JSON.stringify(ca.status()).includes(o.env[aw.ASK_PANE_REF_ENV]) && !ar.logs.some((l) => l.includes(o.env[aw.ASK_PANE_REF_ENV])), 'the token is in no status or log');

    // Closing the pane revokes the token, ends the connection and closes a question still open.
    const call2 = client.callTool({ name: 'ask', arguments: { question: 'Still there?' } }).then((r) => r, (e) => ({ err: e }));
    for (let i = 0; i < 150 && events.filter((e) => e.type === 'worker_question').length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert(ca.closeLaneAsker('pty8') === true, 'the pane\'s token is revoked when it ends');
    const r2 = await withTimeout(call2, 8000, 'ask after close');
    assert(r2.err || (r2.structuredContent && r2.structuredContent.answered === false), 'its open question ends unanswered');
    assert(events.some((e) => e.type === 'question_expired' && e.pane_id === 'pty8'), 'and Blue\'s card says so');
    try { await client.close(); } catch { /* the pipe may have ended it */ }
    await ca.stop();
    assert(ca.status().asks.state === 'stopped' && ca.status().writes.state === 'stopped' && ca.status().wiring.state === 'stopped', 'stop() stops all three');

    // An ask listener that can't open: the other two are stopped again and start() refuses.
    let servers = 0;
    const thirdNet = {
      ...net,
      createServer: (...args) => {
        servers += 1;
        if (servers <= 2) return net.createServer(...args);
        const { EventEmitter } = require('events');
        const srv2 = new EventEmitter();
        srv2.listen = () => { setImmediate(() => srv2.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' }))); return srv2; };
        srv2.close = (cb) => { if (cb) cb(); return srv2; };
        return srv2;
      },
    };
    const tr = rig({ net: thirdNet });
    const ct = createComposerApp(tr.deps);
    const ts = await ct.start();
    assert(ts.ok === false && ts.reason === 'ask_not_listening' && /EACCES/.test(ts.detail), 'start() refuses with the ask listener\'s reason');
    assert(ct.status().wiring.state === 'stopped' && ct.status().writes.state === 'stopped' && ct.watchStatus() === 'off', 'the dispatch listener and the write route are stopped again, and no watch runs');
    assert(ct.openPane('composer-1').ok === false && ct.openLaneWriter('pty8').ok === false && ct.openLaneAsker('pty8').ok === false, 'so no pane gets a token of any kind');
    assert(tr.logs.some((l) => /stopped again: the workers' ask listener did not open/.test(l)), 'Logs say why');
    await ct.stop();
  }

  process.stdout.write('The file\n');
  const src = fs.readFileSync(path.join(__dirname, 'composer-app.js'), 'utf8');
  assert(!/require\(\s*['"](?:node:)?net['"]\s*\)/.test(src), 'composer-app.js loads no network module (net is injected)');
  assert(!/\bsetInterval\b|\bsetTimeout\b/.test(src), 'it has no timer of its own (no retry loop; the watch\'s timer is main\'s)');
}

main().catch((e) => { failed++; console.error(e); }).finally(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
  process.stdout.write(`\ncomposer-app: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
