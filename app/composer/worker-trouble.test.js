'use strict';
// Run: node app/composer/worker-trouble.test.js
//
// S80, V7: a Composer worker that is stopped, held, stuck, slow or failed twice shows a Windows toast and
// the taskbar badge until that is over. The real Composer (composer-app.js) with its real dispatch core,
// lane watch, event log and send path, and the real toast and badge code; the panes and the Windows calls
// (Notification, setOverlayIcon) are stand-ins, so this does not verify Windows drawing them.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createComposerApp } = require('./composer-app');
const { createEventLog } = require('./event-log');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { LONG_RUN_MS, FAILED_TRIES_LIMIT, RECEIPT_GRACE_MS } = require('./lane-watch');
const buildMode = require('../build-mode');
const { createWorkerTrouble, KINDS } = require('./worker-trouble');
const { createWorkerQuestionAlert } = require('./worker-question-alert');
const { createNeedsYouTaskbar } = require('../needs-you-taskbar');
const { createPaneStatusNotifications } = require('../pane-status/pane-status-notifications');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-trouble-'));

function desktop() {
  const toasts = [], badges = [], logs = [];
  let quiet = false;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(message) { super(); this.message = message; this.open = false; }
    show() { this.open = true; toasts.push(this); }
    close() { this.open = false; }
  }
  const win = { isDestroyed: () => false, setOverlayIcon: (img, text) => badges.push(text) };
  const shared = { platform: 'win32', getWindow: () => win, log: (l) => logs.push(l) };
  const notifications = createPaneStatusNotifications({ ...shared, Notification, isQuiet: () => quiet });
  const taskbar = createNeedsYouTaskbar({ ...shared, nativeImage: { createFromDataURL: () => ({}) } });
  const alert = createWorkerQuestionAlert({ notifications, taskbar, log: shared.log });
  const open = () => toasts.filter((t) => t.open).map((t) => t.message.title.replace('Mako — a worker ', ''));
  return { alert, notifications, taskbar, toasts, badges, logs, open, setQuiet: (q) => { quiet = q; } };
}

let runs = 0;
const RECEIPT = (o) => ({ v: 1, outcome: 'done', files_changed: ['app/a.js'], tests: [], open_questions: [], claims: [], ...o });
const LANE = { lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief' };

// The real Composer with one worker at work on its first brief.
async function working(o = {}) {
  const d = desktop();
  const live = new Map(), receipts = new Map(), logs = [], events = [];
  const clock = { t: Date.parse('2026-12-24T12:00:00Z') };
  const now = () => new Date(clock.t);
  const log = createEventLog({ dir: path.join(tmp, `log-${++runs}`) });
  let tick = null;
  let panes = 0;
  const set = (id, state) => { live.set(id, { ...live.get(id), state, since: now().toISOString() }); };
  const app = createComposerApp({
    net, platform: process.platform === 'win32' ? 'win32' : 'linux', socketDir: tmp, log: (l) => logs.push(l), now,
    makeGuard: () => createLlmGuard({ detector: { status: () => ({ state: 'ready', reason: null }), reload: async () => {}, load: async () => {}, classify: async (i) => i.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })) }, masker: createSecretMasker() }),
    getEventLog: () => ({ log, records: log.readBack().records }), getSafePhrase: () => null,
    paneCalls: {
      write: (id, data) => { if (data.startsWith('\u001b[200~')) set(id, 'working'); return { ok: true }; },
      status: (id) => { if (o.unreadable && o.unreadable()) throw new Error('PRIVATE'); return live.get(id) || null; },
      readReceipt: (id) => (o.hangs ? new Promise(() => {}) : receipts.get(id) || { state: 'none', why: 'not_received' }),
    },
    launch: async (req) => {
      const id = `pty${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: now().toISOString(), model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    mintSessionId: () => '00000000-0000-4000-8000-000000000001',
    fencedRoles: new Set(), repos: () => ['AgentCommandCenter'], buildMode: () => buildMode.effectiveMode({ mode: 'steady' }, now()),
    worktreeOf: () => '/w/lane', sleep: async (ms) => { clock.t += ms; }, notify: () => {},
    onEvent: (e) => { events.push(e.type); if (o.brainFails === e.type) throw new Error('PRIVATE'); }, onNotDelivered: () => {},
    watchTimer: { set: (fn) => { tick = fn; return 1; }, clear: () => {} },
    ...(o.noAlert ? {} : { onWorkerTrouble: (id, kind) => { if (o.alertFails && o.alertFails()) throw new Error('PRIVATE'); d.alert.trouble(id, kind); } }),
  });
  const started = await app.start();
  if (!started.ok) throw new Error(`the Composer did not start: ${JSON.stringify(started)} ${logs.join('\n')}`);
  const core = app.core();
  const ok = (r) => { if (!r.ok) throw new Error(JSON.stringify(r)); return r.ok; };
  const { plan_id } = ok(await core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes: [LANE] }));
  const { pane_id: id } = ok(await core.handle('c1', 'start_pane', { plan_id, lane_id: 'l1' }));
  const brief = async () => { ok(await core.handle('c1', 'send_brief', { pane_id: id, brief: 'x'.repeat(220), done_checks: ['the tests pass'] })); await app.onPaneState(id, 'working'); };
  await brief();
  const state = (s) => { if (s === 'gone') live.delete(id); else set(id, s); return app.onPaneState(id, s); };
  const endTurn = async (receipt) => { receipts.set(id, receipt); clock.t += 1000; await state('turn_ended'); clock.t += RECEIPT_GRACE_MS; await tick(); };
  return { ...d, app, core, id, brief, state, endTurn, clock, logs, events, receipts, tick: () => tick(), alertLogs: d.logs };
}

const gone = (r) => r.open().length === 0 && r.taskbar.waiting() === 0 && r.badges[r.badges.length - 1] === '';
const shown = (r, title) => r.open().join('|') === title && r.taskbar.waiting() === 1;

async function main() {
  process.stdout.write('Each trouble, through the real Composer\n');
  {
    const r = await working();
    assert(r.toasts.length === 0 && r.badges.length === 0, 'a worker at work shows nothing');
    await r.core.onWorkerWrite(r.id, '/w/lane/PRIVATE.js');
    assert(shown(r, 'was stopped') && r.badges.join() === '1 pane needs you', 'a write outside its files: "a worker was stopped", and the badge');
    assert(r.toasts[0].message.silent === true && !JSON.stringify([r.toasts[0].message, r.badges, r.alertLogs]).includes('PRIVATE'), 'silent, and without the file\'s name');
    await r.state('turn_ended'); await r.tick(); await r.tick();
    assert(shown(r, 'was stopped') && r.toasts.length === 1, 'it stays while its pane is open, told once');
    await r.state('gone'); await r.tick();
    assert(gone(r), 'closing its pane takes both away');
    await r.app.stop();
  }
  {
    const r = await working();
    await r.endTurn({ state: 'ok', receipt: RECEIPT({ outcome: 'failed' }) });
    assert(r.events.includes('rebrief_allowed') && r.toasts.length === 0, 'a first failure shows nothing: Mako may still try once more');
    await r.brief();
    await r.endTurn({ state: 'ok', receipt: RECEIPT({ outcome: 'failed' }) });
    assert(r.events.includes('lane_failed') && shown(r, 'failed twice'), 'the second: "a worker failed twice"');
    await r.app.stop();
    assert(gone(r), 'the Composer stopping takes it away');
  }
  {
    const r = await working();
    await r.endTurn({ state: 'ok', receipt: { outcome: 'done', PRIVATE: 1 } });
    assert(r.events.includes('lane_held') && shown(r, 'is held for you'), 'a report Mako can\'t check: "a worker is held for you"');
    assert(r.core.releaseLane(r.id) === true && gone(r), 'Blue letting it go on takes it away at once');
    await r.app.stop();
  }
  {
    const r = await working();
    for (let i = 0; i < FAILED_TRIES_LIMIT - 1; i++) r.core.onToolResult(r.id, false);
    assert(r.toasts.length === 0, 'four failed steps show nothing');
    r.core.onToolResult(r.id, false); r.core.onToolResult(r.id, false);
    assert(shown(r, 'looks stuck') && r.toasts.length === 1, 'the fifth: "a worker looks stuck", once');
    await r.tick();
    assert(shown(r, 'looks stuck'), 'it stays while no step works');
    r.core.onToolResult(r.id, true); await r.tick();
    assert(gone(r), 'a step that works takes it away');
    for (let i = 0; i < FAILED_TRIES_LIMIT; i++) r.core.onToolResult(r.id, false);
    assert(shown(r, 'looks stuck') && r.toasts.length === 2, 'and a new run of failures is told again');
    await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    assert(shown(r, 'was stopped'), 'a stop takes the place of "looks stuck", still one pane');
    await r.app.stop();
  }
  {
    const r = await working();
    r.clock.t += LONG_RUN_MS; await r.tick(); await r.tick();
    assert(shown(r, 'is taking long') && r.toasts.length === 1, '90 minutes without a report: "a worker is taking long", once');
    await r.endTurn({ state: 'ok', receipt: RECEIPT() });
    assert(gone(r), 'the end of its turn takes it away');
    await r.brief(); await r.tick();
    assert(gone(r) && r.toasts.length === 1, 'and its next task doesn\'t bring it back');
    await r.app.stop();
  }

  process.stdout.write('Quiet hours\n');
  {
    const r = await working();
    r.setQuiet(true);
    await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    assert(r.toasts.length === 0 && r.taskbar.waiting() === 1, 'nothing pops up; the badge still shows');
    r.setQuiet(false); r.notifications.releaseHeld();
    assert(shown(r, 'was stopped'), 'when they end, the worker still stopped pops up');
    await r.app.stop();
  }

  process.stdout.write('When something fails\n');
  {
    let fails = true;
    const r = await working({ alertFails: () => fails });
    const w = await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    assert(w.allowed === false && r.toasts.length === 0, 'an alert that fails doesn\'t change the stop');
    await r.tick(); await r.tick();
    assert(r.logs.filter((l) => /could not be shown outside Mako's window.*\(Error\)$/.test(l)).length === 1, 'Logs name it once');
    fails = false; await r.tick();
    assert(shown(r, 'was stopped'), 'and it is tried again');
    await r.app.stop();
  }
  {
    let bad = false;
    const r = await working({ unreadable: () => bad });
    await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    bad = true; await r.tick();
    assert(shown(r, 'was stopped') && r.logs.some((l) => /state could not be read, so its notice stays \(Error\)$/.test(l)), 'a state that can\'t be read keeps the notice');
    assert(!r.logs.some((l) => /worker's state/.test(l) && l.includes('PRIVATE')), 'without the error\'s words');
    await r.app.stop();
  }
  {
    const r = await working({ brainFails: 'lane_released' });
    await r.endTurn({ state: 'ok', receipt: { outcome: 'done', PRIVATE: 1 } });
    assert(shown(r, 'is held for you') && r.core.releaseLane(r.id) === true && gone(r), 'an event the brain tab fails on is still seen here');
    await r.app.stop();
  }
  {
    const o = { hangs: false };
    const r = await working(o);
    await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    o.hangs = true;
    await r.state('turn_ended');
    r.clock.t += RECEIPT_GRACE_MS;
    r.tick(); // never ends: its receipt read hangs
    await r.state('gone'); r.tick();
    assert(gone(r), 'a report read that hangs doesn\'t hold a notice up');
    await r.app.stop();
  }
  {
    const r = await working({ noAlert: true });
    const w = await r.core.onWorkerWrite(r.id, '/w/lane/other.js');
    await r.tick();
    assert(w.allowed === false && r.events.includes('lane_stopped') && r.toasts.length === 0, 'without onWorkerTrouble the Composer works as before');
    await r.app.stop();
  }

  process.stdout.write('The rules alone\n');
  {
    const said = [];
    let held = 'x';
    const t = createWorkerTrouble({ status: (id) => (id === 'closed' ? null : { state: 'working' }), laneView: () => ({ failed_tries: true }), laneHeld: () => held, tell: (id, k) => said.push(`${id}:${k}`), log: () => {} });
    for (const type of ['long_run', 'failed_tries', 'lane_held', 'lane_failed', 'lane_stopped']) t.onEvent({ type, pane_id: 'a' });
    assert(said.join() === ['a:long_run', 'a:failed_tries', 'a:held', 'a:failed_twice', 'a:stopped'].join() && KINDS[0] === 'stopped', 'the most urgent one is told');
    said.length = 0;
    t.onEvent({ type: 'lane_stopped', pane_id: 'closed' });
    for (const e of [null, {}, { type: 'lane_stopped' }, { type: 'claim_check', pane_id: 'b' }, { type: 'constructor', pane_id: 'b' }, { type: 'lane_released', pane_id: 'b' }]) t.onEvent(e);
    held = null; t.check();
    assert(said.length === 0, 'a pane already closed and any other event say nothing');
    t.clear(); t.check();
    assert(said.join() === 'a:null', 'clear takes everything back, once');
    let threw = 0;
    for (const n of ['status', 'laneView', 'laneHeld', 'tell', 'log']) {
      try { createWorkerTrouble({ status() {}, laneView() {}, laneHeld() {}, tell() {}, log() {}, [n]: undefined }); } catch (e) { if (new RegExp(n).test(e.message)) threw++; }
    }
    assert(threw === 5, 'a missing part is refused by name');
    const d = desktop();
    d.alert.observe({ type: 'worker_question', question_id: 'q1', pane_id: 'pty1' });
    for (const k of KINDS) d.alert.trouble(`x-${k}`, k);
    assert(d.toasts.length === KINDS.length + 1 && new Set(d.toasts.map((x) => x.message.title)).size === KINDS.length + 1, 'every kind has its own words');
    d.alert.trouble('pty1', 'stopped');
    assert(d.taskbar.waiting() === KINDS.length + 1, 'a worker that asks and is stopped is one pane');
  }

  process.stdout.write('main.js\n');
  {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert(/createComposerApp\(\{[\s\S]*?\r?\n {2}onWorkerTrouble: \(paneId, kind\) => workerQuestionAlert\.trouble\(paneId, kind\),[\s\S]*?\r?\n\}\);/.test(src), 'joins it to the one toast and the one badge');
  }
}

main().catch((e) => { failed++; process.stderr.write(`  x FAIL: ${e && e.stack}\n`); }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nworker-trouble: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
