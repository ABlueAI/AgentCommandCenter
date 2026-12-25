'use strict';
// Run: node app/composer/plan-cards.test.js
//
// S80 part 2c (c): Blue sees the plan card and his click approves it. plan-cards.js keeps what the
// dispatch core announced; brain-conversation.js planCardFrom and renderPlanCard draw it and send the
// approval. End to end on the real core (dispatch-server.js, the real Claude adapter, event log and
// send path, fake panes): a plan the Composer proposes reaches the card, a synthetic click approves
// nothing, Blue's click on Start lets that Tier 2 lane start and no other, and a refusal is shown.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlanCards, MAX_PLANS } = require('./plan-cards');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const C = require('../renderer/brain-conversation');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-plan-cards-'));
const tick = () => new Promise((r) => setImmediate(r));

// The same small DOM stub as brain-conversation.test.js.
class Node {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { for (const fn of this.listeners[type] || []) fn(ev); }
  all(pred, out) { out = out || []; for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
const doc = { createElement: (tag) => new Node(tag) };
const TRUSTED = { isTrusted: true, type: 'click' };
const SYNTHETIC = { isTrusted: false, type: 'click' };

function coreRig() {
  const dir = path.join(tmpRoot, `core-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const log = createEventLog({ dir });
  log.readBack();
  const launches = [];
  const live = new Map();
  let panes = 0, sids = 0, ids = 0;
  const adapter = createClaudeAdapter({
    log,
    records: [],
    launch: async (req) => {
      launches.push(req);
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-25T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write: () => ({ ok: true }),
    status: (id) => live.get(id) || null,
    lastMessage: () => undefined,
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    isPaused: () => false,
  });
  const cards = createPlanCards();
  const events = [];
  const sendPath = createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => core.isPaused() });
  let clock = Date.parse('2026-12-25T08:00:00Z');
  const core = createDispatchCore({ unguardedAdaptersForTests: true,
    log,
    adapters: { claude: adapter },
    repos: () => ['AgentCommandCenter'],
    sendPath,
    sleep: async (ms) => { clock += ms; },
    now: () => new Date(clock),
    randomId: () => `id${++ids}`,
    // As main.js wires it: every event reaches the plan cards.
    onEvent: (e) => { events.push(e); cards.note(e); },
    worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock)),
  });
  // composer-app.js approve's answer shape: { ok: true } or { ok: false, code, reason }, never a throw.
  const approvals = [];
  const approve = (a) => {
    approvals.push(a);
    try { core.approve({ caller_id: a.caller_id, plan_id: a.plan_id, lane_id: a.lane_id === undefined ? null : a.lane_id, kind: a.kind }); }
    catch (e) { return { ok: false, code: e && typeof e.code === 'string' ? e.code : 'approve_failed', reason: String(e && e.message) }; }
    return { ok: true };
  };
  return { core, cards, events, launches, approve, approvals };
}

const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 2, context: 'the brief', ...o });
const PLAN = (lanes, o) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes, why: 'two parts', ...o });
const refused = (r, code) => r && r.refusal && r.refusal.code === code;

async function main() {
  process.stdout.write('The plan store (plan-cards.js)\n');
  {
    const pc = createPlanCards();
    const plan = PLAN([LANE()]);
    const answer = { plan_id: 'plan-a', task_id: 'task-a', state: 'proposed', lane_check: { ok: true, conflicts: [] }, agent_count: 1 };
    assert(pc.read().ok === true && pc.read().plans.length === 0, 'empty at first');
    assert(pc.note({ type: 'plan_proposed', caller_id: 'pty1', plan_id: 'plan-a', plan, answer }) === true, 'a proposed plan is kept');
    const r = pc.read().plans[0];
    assert(r.caller_id === 'pty1' && r.plan_id === 'plan-a' && JSON.stringify(r.input) === JSON.stringify(plan) && JSON.stringify(r.output) === JSON.stringify(answer) && r.approved.length === 0, 'read gives the plan, its answer and no approvals');
    r.input.title = 'changed by the window';
    plan.title = 'changed by the core';
    assert(pc.read().plans[0].input.title === 'A task', 'what is read is a copy both ways');
    for (const [what, e] of [
      ['no caller', { type: 'plan_proposed', plan_id: 'plan-b', plan, answer }],
      ['a caller that is not an id', { type: 'plan_proposed', caller_id: 'PTY 1', plan_id: 'plan-b', plan, answer: { ...answer, plan_id: 'plan-b' } }],
      ['no answer', { type: 'plan_proposed', caller_id: 'pty1', plan_id: 'plan-b', plan }],
      ['an answer for another plan', { type: 'plan_proposed', caller_id: 'pty1', plan_id: 'plan-b', plan, answer }],
      ['an unknown event', { type: 'state', pane_id: 'pty1' }],
      ['not an object', 'plan_proposed'],
    ]) assert(pc.note(e) === false && pc.size() === 1, `ignored: ${what}`);
    assert(pc.note({ type: 'approved', caller_id: 'pty2', plan_id: 'plan-a', lanes: ['l1'], kind: 'start' }) === false && pc.read().plans[0].approved.length === 0, 'an approval from another Composer pane is not shown on this card');
    assert(pc.note({ type: 'approved', caller_id: 'pty1', plan_id: 'plan-a', lanes: ['l1'], kind: 'max' }) === false && pc.read().plans[0].approved.length === 0, 'Opus 5.5 at max alone does not mark the lane approved');
    assert(pc.note({ type: 'approved', caller_id: 'pty1', plan_id: 'plan-a', lanes: ['l1'], kind: 'start' }) === true && pc.read().plans[0].approved.join() === 'l1', 'Blue\'s start marks the lane approved');
    const small = createPlanCards({ max: 2 });
    for (const id of ['plan-1', 'plan-2', 'plan-3']) small.note({ type: 'plan_proposed', caller_id: 'pty1', plan_id: id, plan, answer: { ...answer, plan_id: id } });
    assert(small.read().plans.map((p) => p.plan_id).join() === 'plan-3,plan-2', 'newest first, and only the newest are kept');
    assert(MAX_PLANS === 10 && createPlanCards().read().ok === true, 'ten by default');
  }

  process.stdout.write('End to end: the Composer proposes, Blue sees the card, his click approves\n');
  {
    const { core, cards, events, launches, approve, approvals } = coreRig();
    const r = await core.handle('pty1', 'propose_plan', PLAN([LANE(), LANE({ lane_id: 'l2', files: ['app/b.js'] })]));
    assert(r.ok && r.ok.state === 'proposed', 'the core accepts the plan');
    const ev = events.find((e) => e.type === 'plan_proposed');
    assert(ev && JSON.stringify(ev.answer) === JSON.stringify(r.ok), 'the core\'s event carries the same answer the Composer got');
    const rec = cards.read().plans[0];
    assert(rec && rec.plan_id === r.ok.plan_id && rec.caller_id === 'pty1', 'the plan reaches the card store');

    let redraws = 0;
    const view = C.planCardFrom(rec, approve, () => { redraws++; });
    assert(view.ok === true && view.card.rows.length === 2 && view.started.size === 0, 'the card is built from it');
    const el = C.renderPlanCard(doc, view.card, view.handlers, view.started);
    assert(/A task/.test(el.textContent) && /Tier 2/.test(el.textContent) && /Writes: app\/a\.js/.test(el.textContent), 'Blue sees the title, each lane\'s tier and its files');
    const btn = (action, lane) => el.all((n) => n.attrs['data-action'] === action && (!lane || n.attrs['data-lane'] === lane))[0];
    const status = el.all((n) => n.attrs['data-plan-status'] !== undefined)[0];

    assert(refused(await core.handle('pty1', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l1' }), 'tier_needs_start') && launches.length === 0, 'before his click the Tier 2 lane is refused');
    btn('start', 'l1').fire('click', SYNTHETIC);
    await tick(); await tick();
    assert(approvals.length === 0 && /Only your own click/.test(status.textContent), 'a synthetic click approves nothing, and the card says why');
    assert(refused(await core.handle('pty1', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l1' }), 'tier_needs_start'), 'and the lane is still refused');

    btn('start', 'l1').fire('click', TRUSTED);
    await tick(); await tick();
    assert(approvals.length === 1 && JSON.stringify(approvals[0]) === JSON.stringify({ caller_id: 'pty1', plan_id: rec.plan_id, lane_id: 'l1', kind: 'start' }), 'Blue\'s click sends one approval, for that lane only');
    assert(redraws === 1, 'and asks for a redraw');
    assert(cards.read().plans[0].approved.join() === 'l1', 'the card store marks the lane approved');
    const s1 = await core.handle('pty1', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l1' });
    assert(s1.ok && s1.ok.state === 'starting' && launches.length === 1, 'the Composer\'s start_pane for that lane now starts it');
    assert(refused(await core.handle('pty1', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l2' }), 'tier_needs_start') && launches.length === 1, 'the other lane still waits for its own click');
    assert(refused(await core.handle('pty2', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l2' }), 'unknown_plan'), 'another Composer pane can\'t use the plan');

    const again = C.planCardFrom(cards.read().plans[0], approve);
    const el2 = C.renderPlanCard(doc, again.card, again.handlers, again.started);
    const row1 = el2.all((n) => n.tagName === 'LI' && n.attrs['data-lane'] === 'l1')[0];
    assert(row1.attrs['data-state'] === 'approved' && /State: approved/.test(row1.textContent) && !row1.all((n) => n.attrs['data-action'] === 'start').length, 'redrawn, the approved lane says so and has no second Start');

    const allBtn = el2.all((n) => n.attrs['data-action'] === 'startAll')[0];
    allBtn.fire('click', TRUSTED);
    await tick(); await tick(); await tick();
    assert(approvals.length === 2 && approvals[1].lane_id === 'l2', 'Start all approves the lanes the card can start, one call each');
    assert((await core.handle('pty1', 'start_pane', { plan_id: rec.plan_id, lane_id: 'l2' })).ok && launches.length === 2, 'and that lane then starts');
  }

  process.stdout.write('Refusals reach the card\n');
  {
    const { core, cards, approve } = coreRig();
    await core.handle('pty1', 'propose_plan', PLAN([LANE()]));
    const rec = cards.read().plans[0];
    const view = C.planCardFrom({ ...rec, plan_id: rec.plan_id }, (a) => approve({ ...a, plan_id: 'plan-gone' }));
    const el = C.renderPlanCard(doc, view.card, view.handlers, view.started);
    el.all((n) => n.attrs['data-action'] === 'start')[0].fire('click', TRUSTED);
    await tick(); await tick();
    const status = el.all((n) => n.attrs['data-plan-status'] !== undefined)[0];
    assert(/Not started \(unknown_plan\)/.test(status.textContent), 'a plan the core no longer knows (Mako restarted) is refused on the card by its code');
    const rejects = C.renderPlanCard(doc, view.card, C.planCardFrom(rec, () => Promise.reject(new Error('ipc closed'))).handlers, view.started);
    rejects.all((n) => n.attrs['data-action'] === 'start')[0].fire('click', TRUSTED);
    await tick(); await tick(); await tick();
    assert(/handler-failed/.test(rejects.all((n) => n.attrs['data-plan-status'] !== undefined)[0].textContent), 'a rejected IPC call is shown, never silent');
    const odd = C.planCardFrom(rec, approve);
    assert(odd.handlers.onStart('l1', [{ tool: 'start_pane', args: { plan_id: 'plan-other', lane_id: 'l1' } }]).ok === false, 'a start call for another plan sends no approval');
    assert(C.planCardFrom(null, approve).ok === false && C.planCardFrom({ ...rec, caller_id: 'PTY 1' }, approve).ok === false, 'a record with no Composer pane is refused');
    assert(C.planCardFrom(rec, null).reason === 'not-wired', 'no approve call means not-wired');
    assert(C.planCardFrom({ ...rec, output: { ...rec.output, task_id: 'task-b' } }, approve).ok === false, 'a plan the card can\'t draw whole is refused, never drawn in part');
    assert(C.planCardFrom({ ...rec, approved: ['l9', 'l1'] }, approve).started.size === 1, 'an approval for a lane the plan doesn\'t have is ignored');
  }

  process.stdout.write('Wired in main.js, preload.js and app.js\n');
  {
    const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    const mainSrc = read('main.js');
    const preloadSrc = read('preload.js');
    const appSrc = read(path.join('renderer', 'app.js'));
    assert(/\r?\nhandleTrustedIpc\('composer-plans-read', \(\) => composerPlanCards\.read\(\)\);\r?\n/.test(mainSrc), 'main.js: the read is its own fixed, sender-checked IPC call with no argument');
    assert(/try \{ composerPlanCards\.note\(event\); \} catch/.test(mainSrc) && mainSrc.indexOf('composerPlanCards.note(event)') > mainSrc.indexOf('const composerApp = createComposerApp({'), 'main.js: the Composer\'s events reach the plan cards, and a failure is caught');
    assert(/composerPlansRead: \(\) => ipcRenderer\.invoke\('composer-plans-read'\),/.test(preloadSrc), 'preload.js: the read sends nothing');
    assert(/conv\.planCardFrom\(rec, \(a\) => cc\.composerApprove\(a\),/.test(appSrc) && /conv\.renderPlanCard\(document, view\.card, view\.handlers, view\.started\)/.test(appSrc), 'app.js draws the newest card with the approve call');
    assert(/brainConvoRefresh\(\); brainPlanRefresh\(\); \} \}, 5000\);/.test(appSrc), 'app.js redraws it on the brain tab\'s 5-second refresh');
    assert(!/innerHTML/.test(appSrc.slice(appSrc.indexOf('let brainPlanBusy'), appSrc.indexOf('// S82: "What Mako knows"'))), 'app.js\'s plan card code uses no innerHTML');
  }

  process.stdout.write(`\nplan-cards: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { process.stderr.write(`plan-cards: crashed: ${e && e.stack}\n`); process.exitCode = 1; });
