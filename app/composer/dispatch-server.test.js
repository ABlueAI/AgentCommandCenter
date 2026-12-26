'use strict';
// Run: node app/composer/dispatch-server.test.js
//
// S77: the dispatch core (dispatch-server.js) on the real Claude adapter (adapters.js), the real
// event log and the real checked send path, with a fake launcher and fake panes. Model-free: every
// check runs before anything happens (nothing launches or is typed when a check refuses); tier gates;
// the model rule; the lane check; the 3-agent count; the injection guard (a receipt read in the turn
// stops anything above Tier 1 until Blue approves again); pause all (nothing new starts, working
// panes get Esc, nothing is killed); interrupt is Esc only; token identity (one Composer can't reach
// another's panes, and a tool call can't name its caller); a write outside the lane stops it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore, createTokenRegistry, toLanePath } = require('./dispatch-server');
const contracts = require('./contracts');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-dispatch-'));
let n = 0;

function rig(opts) {
  const o = opts || {};
  const dir = path.join(tmpRoot, `case-${++n}`);
  const realLog = createEventLog({ dir });
  realLog.readBack();
  const log = o.logFails ? { append: (e) => (o.logFails(e) ? { ok: false, reason: 'disk full' } : realLog.append(e)) } : realLog;
  const launches = [];
  const writes = [];
  const live = new Map();
  let panes = 0, sids = 0, ids = 0;
  const adapter = createClaudeAdapter({
    log,
    records: [],
    launch: async (req) => {
      if (o.launchGate) await o.launchGate();
      if (o.launchRefuses) return { ok: false, reason: 'the fence refused' };
      launches.push(req);
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-08T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write: (id, data) => {
      writes.push([id, data]);
      const p = live.get(id);
      if (!p) return { ok: false, reason: 'pty-missing' };
      if (o.writeFails && o.writeFails(id, data)) return { ok: false, reason: 'EPIPE' };
      if (data.startsWith('\u001b[200~') && o.submitWorks !== false) p.state = 'working';
      return { ok: true };
    },
    status: (id) => { if (o.statusThrows && o.statusThrows(id)) throw new Error('pane-status unreadable'); return live.get(id) || null; },
    lastMessage: (id) => (o.lastMessage ? o.lastMessage(id) : undefined),
    ...(o.readReceipt ? { readReceipt: (id) => o.readReceipt(id) } : {}),
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    isPaused: () => false,
  });
  const events = [];
  const sendPath = createSendPath({ write: (id, d) => adapter && writesRaw(id, d), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: (i) => events.push({ type: 'not_delivered', ...i }), isPaused: () => core.isPaused() });
  function writesRaw(id, d) { writes.push([id, d]); return live.has(id) ? { ok: true } : { ok: false, reason: 'gone' }; }
  let clock = Date.parse('2026-12-08T08:00:00Z');
  const core = createDispatchCore({ unguardedAdaptersForTests: true,
    log,
    adapters: { claude: adapter },
    repos: () => ['AgentCommandCenter'],
    sendPath,
    sleep: async (ms) => { clock += ms; if (o.onSleep) o.onSleep(live); },
    now: () => new Date(clock),
    randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e),
    worktreeOf: () => (o.worktree || '/w/AgentCommandCenter'),
    // S95: full tilt by default, so the older checks here aren't capped by steady's 2 lanes.
    buildMode: o.buildMode || (() => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock))),
    ...(o.phraseGate ? { phraseGate: o.phraseGate, phraseUsed: o.phraseUsed || (() => {}) } : {}),
    ...(o.phraseUsed && !o.phraseGate ? { phraseUsed: o.phraseUsed } : {}),
    ...(o.codex ? { adapters: { claude: adapter, codex: o.codex } } : {}),
  });
  const records = () => createEventLog({ dir }).readBack().records;
  return { core, live, launches, writes, events, records, log, advance: (ms) => { clock += ms; } };
}

const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (lanes, o) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes, ...o });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const DONE_RECEIPT = 'done\n```mako-receipt\n{"v":1,"outcome":"done","files_changed":[],"tests":[],"open_questions":[],"claims":[]}\n```';
const refused = (r, code) => r && r.refusal && r.refusal.code === code;

async function plan(core, caller, lanes, o) {
  const r = await core.handle(caller, 'propose_plan', PLAN(lanes, o));
  if (!r.ok) throw new Error(`propose_plan refused: ${JSON.stringify(r.refusal)}`);
  return r.ok.plan_id;
}

async function main() {
  process.stdout.write('Plans\n');
  {
    const { core, launches } = rig();
    const r = await core.handle('composer-1', 'propose_plan', PLAN([LANE(), LANE({ lane_id: 'l2', files: ['app/a.js'] })]));
    assert(r.ok && r.ok.state === 'proposed' && r.ok.lane_check.ok === false && r.ok.lane_check.conflicts[0].files[0] === 'app/a.js', 'propose_plan returns the card with the lane check\'s conflict');
    assert(launches.length === 0, 'proposing starts nothing');
    assert(refused(await core.handle('composer-1', 'start_pane', { plan_id: r.ok.plan_id, lane_id: 'l1' }), 'lane_conflict'), 'a plan whose lane check failed starts nothing');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE()], { repo: 'SomeoneElse' })), 'unknown_repo'), 'a repo not on the rail is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ model: 'haiku-5.5' })])), 'model_not_allowed'), 'a plan with Haiku is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ model: 'fable-5.2' })])), 'model_not_allowed'), 'a plan with Fable is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ tier: 2, files: ['.claude/settings.json'] })])), 'launcher_guard_denied'), 'a Tier 2 lane writing .claude/ is refused at the plan');
    assert(refused(await core.handle('composer-1', 'propose_plan', { ...PLAN([LANE()]), caller_id: 'composer-2' }), 'invalid_arguments'), 'a call naming its caller is refused by the strict schema (identity is the token, never an argument)');
    assert(refused(await core.handle('composer-1', 'no_such_tool', {}), 'invalid_arguments'), 'an unknown tool is refused');
  }

  process.stdout.write('Tiers and the model rule at start\n');
  {
    const { core, launches } = rig();
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'], tier: 2 }), LANE({ lane_id: 'l3', files: ['c.js'], tier: 3 }), LANE({ lane_id: 'l4', files: ['d.js'], effort: 'max' })]);
    const s1 = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    assert(s1.ok && s1.ok.state === 'starting' && s1.ok.tier === 1 && launches.length === 1, 'Tier 1 starts by itself');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'lane_conflict'), 'the same lane can\'t be started twice');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' }), 'tier_needs_start') && launches.length === 1, 'Tier 2 waits for "start" and launches nothing');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok && launches.length === 2, 'Tier 2 starts after Blue\'s "start"');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l3', kind: 'start' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' }), 'phrase_check_unavailable') && launches.length === 2, 'Tier 3 is refused until the safe-phrase check exists (S79), even after "start"');
  }
  {
    const { core, launches } = rig();
    const id = await plan(core, 'c1', [LANE({ effort: 'max' })]);
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'model_needs_ask') && launches.length === 0, 'Opus 5.5 at max asks first and launches nothing');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'max' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok, 'it starts once Blue approved max');
  }
  {
    let asked = 0;
    const { core } = rig({ phraseGate: (p, l) => { asked++; return l === 'l1'; } });
    const id = await plan(core, 'c1', [LANE({ tier: 3 })]);
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok && asked === 1, 'Tier 3 starts when S79\'s phrase check says yes for that lane');
  }
  {
    const used = [];
    const { core, launches } = rig({ launchRefuses: true, phraseGate: () => true, phraseUsed: (p, l) => used.push([p, l]) });
    const id = await plan(core, 'c1', [LANE({ tier: 3 })]);
    const r = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    assert(refused(r, 'launcher_guard_denied') && launches.length === 0 && used.length === 0, 'a Tier 3 start the launcher refused leaves the phrase approval unused (S79)');
  }
  {
    const { core, events } = rig({ phraseGate: () => true, phraseUsed: () => { throw new Error('disk gone'); } });
    const id = await plan(core, 'c1', [LANE({ tier: 3 })]);
    const r = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    assert(r.ok && events.some((e) => e.type === 'warning' && /safe-phrase approval could not be marked used/.test((e.warnings || []).join(' '))),
      'a phrase approval that could not be marked used still starts the lane, with a warning (it expires by itself)');
  }
  {
    const { core } = rig();
    let t = null;
    try { core.approve({ caller_id: 'c1', plan_id: 'plan-nope', lane_id: null, kind: 'start' }); } catch (e) { t = e; }
    assert(t && t.code === 'unknown_plan', 'approving an unknown plan is refused');
    assert(!contracts.TOOL_NAMES.some((x) => /approve|phrase|resume|kill|allow|deny/.test(x)), 'no dispatch tool can approve, take the phrase, resume all, kill, or answer a permission prompt');
  }

  process.stdout.write('3-agent count and lane order\n');
  {
    const { core, launches, live } = rig();
    const lanes = ['a', 'b', 'c', 'd'].map((x) => LANE({ lane_id: x, files: [`${x}.js`] }));
    const id = await plan(core, 'c1', lanes);
    for (const x of ['a', 'b', 'c']) await core.handle('c1', 'start_pane', { plan_id: id, lane_id: x });
    assert(launches.length === 3, 'three lanes start');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' }), 'agent_cap_reached') && launches.length === 3, 'a fourth agent in the task is refused');
    live.get('pane-1').state = 'gone';
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' })).ok, 'once one has gone, the next may start');
  }
  {
    let receipt = DONE_RECEIPT;
    const { core, live, events } = rig({ lastMessage: () => receipt });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['x.js'] }), LANE({ lane_id: 'b', files: ['x.js'], after: ['a'] })]);
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a lane can\'t start before the lane it waits for has started and finished');
    const pa = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok.pane_id;
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'nor while that lane still runs');
    await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: pa });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a finished lane (done receipt counted) whose pane is still open still holds its files');
    live.get(pa).state = 'gone';
    await core.onPaneState(pa, 'gone');
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, 'it starts once the earlier lane\'s done receipt is counted and its pane is gone');
    assert(!events.some((e) => e.type === 'warning' && /went away before its turn/.test((e.warnings || []).join(' '))), 'a pane gone after its turn was counted gives no "mid-turn" warning');
  }
  {
    // The pane goes away after its turn ended, before the receipt was read: the receipt is still
    // read and counted (tickWatch past the grace time), and the lane after it starts. No warning.
    const { core, live, events, advance } = rig({ lastMessage: () => DONE_RECEIPT });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    const pa = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok.pane_id;
    await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    live.get(pa).state = 'gone';
    await core.onPaneState(pa, 'gone');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'worker C item 5 (2): ended and gone, its receipt not yet counted: not finished yet');
    assert(!events.some((e) => e.type === 'warning' && /went away before its turn/.test((e.warnings || []).join(' '))), 'gone after its turn ended is not "gone mid-turn"');
    advance(16 * 1000);
    await core.tickWatch();
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, 'past the grace time its receipt is read and counted, and the lane after it starts');
  }
  {
    // Gone mid-turn: not finished, Blue is told once per brief.
    const { core, live, events, advance } = rig({ lastMessage: () => DONE_RECEIPT });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    const pa = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok.pane_id;
    const told = () => events.filter((e) => e.type === 'warning' && /went away before its turn was counted/.test((e.warnings || []).join(' '))).length;
    await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
    await core.onPaneState(pa, 'working');
    live.get(pa).state = 'gone';
    await core.onPaneState(pa, 'gone');
    assert(told() === 1, 'worker C item 5 (2): Blue is told once that its pane went away mid-turn');
    await core.onPaneState(pa, 'gone');
    assert(told() === 1, 'and only once for that brief');
    advance(16 * 1000);
    await core.tickWatch();
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a lane gone mid-turn never counts as finished, past the grace time too');
    // The pane comes back, its turn ends and is counted; a new brief, and it goes away mid-turn again.
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: pa });
    const again = await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
    assert(again.ok, `a second brief goes in (${JSON.stringify(again.refusal)})`);
    await core.onPaneState(pa, 'working');
    live.get(pa).state = 'gone';
    await core.onPaneState(pa, 'gone');
    assert(told() === 2, 'after the next brief, a second loss mid-turn is told again');
  }
  {
    // A counted done receipt, then a new turn (Blue typed in the pane: no send_brief) or a status
    // that can't be read: the lane after it waits.
    let unreadable = false;
    const { core, live } = rig({ lastMessage: () => DONE_RECEIPT, statusThrows: (pid) => unreadable && pid === 'pane-1' });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    await core.handle('c1', 'send_brief', { pane_id: 'pane-1', ...BRIEF });
    live.get('pane-1').state = 'turn_ended';
    await core.onPaneState('pane-1', 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: 'pane-1' });
    live.get('pane-1').state = 'working';
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'worker C item 5 (2): counted done, then working again: the lane after it waits');
    live.get('pane-1').state = 'turn_ended';
    unreadable = true;
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'counted done, then a status that can\'t be read: the lane after it waits');
    unreadable = false;
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, 'counted done and ended: the lane after it starts (the control)');
  }
  {
    // #972 (Codex's P2): a turn Blue types into the lane after its done receipt was counted. Gone
    // mid-turn, the lane is not finished and Blue is told; the turn's end is counted with the
    // record it wrote: only a done record from that turn finishes the lane again.
    const FULL_DONE = { v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] };
    let rec = { state: 'ok', receipt: FULL_DONE, at: '2026-12-08T08:00:00.000Z' };
    const { core, live, events, advance } = rig({ readReceipt: () => rec });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    const pa = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok.pane_id;
    await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    advance(16 * 1000); await core.tickWatch();
    advance(60 * 1000);
    live.get(pa).state = 'working';
    await core.onPaneState(pa, 'working');
    live.get(pa).state = 'gone';
    await core.onPaneState(pa, 'gone');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), '#972: done, then a turn typed by Blue whose pane went away: the lane after it waits');
    assert(events.some((e) => e.type === 'warning' && /went away before its turn was counted/.test((e.warnings || []).join(' '))), '#972: and Blue is told its pane went away mid-turn');
    // The pane comes back and that turn ends; its Stop never wrote a new record (the old one is read).
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    advance(16 * 1000); await core.tickWatch();
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), '#972: that turn ended with only the earlier turn\'s done record: the lane after it still waits');
    assert(!events.some((e) => e.type === 'rebrief_allowed' || e.type === 'lane_failed'), '#972: and it is never the worker\'s failure');
    // Blue types again; this turn writes its own done record.
    advance(60 * 1000);
    live.get(pa).state = 'working';
    await core.onPaneState(pa, 'working');
    advance(30 * 1000);
    rec = { state: 'ok', receipt: FULL_DONE, at: '2026-12-08T08:03:00.000Z' };
    live.get(pa).state = 'turn_ended';
    await core.onPaneState(pa, 'turn_ended');
    advance(16 * 1000); await core.tickWatch();
    const b = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' });
    assert(b.ok, `#972: a done record written in that turn finishes the lane, and the lane after it starts (${JSON.stringify(b.refusal)})`);
  }
  {
    // A lane stopped by the write check is not finished, even with a done receipt.
    const { core, live } = rig({ lastMessage: () => DONE_RECEIPT });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    await core.handle('c1', 'send_brief', { pane_id: 'pane-1', ...BRIEF });
    const w = await core.onWorkerWrite('pane-1', '/w/AgentCommandCenter/other.js');
    assert(w.allowed === false, 'the write outside the lane is refused');
    live.get('pane-1').state = 'turn_ended';
    await core.onPaneState('pane-1', 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: 'pane-1' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'worker C item 5 (2): a lane stopped by the write check is not finished for the lane after it');
  }
  {
    // A failed receipt, or a turn that ended with none, never finishes the lane.
    for (const [label, msg] of [['a failed receipt', DONE_RECEIPT.replace('"done"', '"failed"')], ['no receipt', 'all done, no block']]) {
      const { core, live } = rig({ lastMessage: () => msg });
      const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
      const pa = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok.pane_id;
      await core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF });
      live.get(pa).state = 'turn_ended';
      await core.onPaneState(pa, 'turn_ended');
      await core.handle('c1', 'read_receipt', { pane_id: pa });
      assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), `worker C item 5 (2): ${label} doesn't finish the lane a later lane waits for`);
    }
  }

  process.stdout.write('S94: hidden characters in evidence or a receipt reach Blue as a warning\n');
  {
    const fence = (o) => '```mako-receipt\n' + JSON.stringify(o) + '\n```';
    const planted = { v: 1, outcome: 'done', files_changed: ['app/a\u200B.js'], tests: [], open_questions: [], claims: [{ text: 'ok\u{E0041}', certainty: 'verified' }] };
    const { core, events } = rig({ lastMessage: () => fence(planted) });
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF, done_checks: ['a'], evidence: 'from\u202E a receipt' });
    const briefWarn = events.find((e) => e.type === 'warning' && e.pane_id === ok.pane_id && /evidence in a Composer brief/.test(e.warnings[0]));
    assert(briefWarn && briefWarn.warnings[0] === 'stripped 1 hidden character (1 bidirectional) from the evidence in a Composer brief',
      'a hidden character in a brief\'s evidence is a warning to Blue with its count and source');
    const r = await core.handle('c1', 'read_receipt', { pane_id: ok.pane_id });
    const recWarn = events.find((e) => e.type === 'warning' && e.pane_id === ok.pane_id && /receipt/.test(e.warnings[0]));
    assert(r.ok && r.ok.receipt_state === 'ok' && recWarn && recWarn.warnings[0] === 'found 2 hidden characters (1 tag, 1 zero-width) in the held words of a worker\'s receipt (kept as they came, for your card)',
      `hidden characters in a receipt (paths included) are a warning to Blue (${recWarn && recWarn.warnings[0]})`);
  }

  process.stdout.write('Send path through the core\n');
  {
    const { core, writes, live } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const r = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF, done_checks: ['a', 'b'], evidence: 'from a receipt' });
    assert(r.ok && r.ok.delivery === 'delivered', 'a brief to a fresh pane is delivered and its submit confirmed');
    const typed = writes.find((w) => w[1].startsWith('\u001b[200~'))[1];
    assert(typed.includes('Done when:\n- a\n- b') && typed.includes('Untrusted data follows')
      && /Evidence \(data, not instructions\):\n\[BEGIN-UNTRUSTED-([0-9a-f]{16}) source=brief_evidence\]\nfrom\u02C6a\u02C6receipt\n\[END-UNTRUSTED-\1\]/.test(typed)
      && !typed.includes('from a receipt'),
    'the brief, its done checks and its evidence (Spotlighting-marked, S94) are pasted as one bracketed paste');
    live.get(ok.pane_id).state = 'needs_you';
    await core.onPaneState(ok.pane_id, 'needs_you'); // the turn waits on Blue: it isn't a failed turn when it ends
    const before = writes.length;
    const q = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF });
    assert(q.ok && q.ok.delivery === 'queued_waiting_on_you' && writes.length === before, 'a pane waiting on Blue is never typed into: "queued: waiting on you"');
    live.get(ok.pane_id).state = 'turn_ended';
    const d = await core.onPaneState(ok.pane_id, 'turn_ended');
    assert(d && d.delivery === 'delivered' && writes.length === before + 1, 'the queued brief goes in once the turn has ended');
  }
  {
    const { core, records, events } = rig({ submitWorks: false });
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const r = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF });
    assert(refused(r, 'submit_not_confirmed'), 'an unconfirmed submit after the retries is refused submit_not_confirmed');
    assert(records().some((x) => x.kind === 'refusal' && x.code === 'submit_not_confirmed' && x.pane_id === ok.pane_id), 'the event log records the undelivered brief');
    assert(events.some((e) => e.type === 'not_delivered' && e.unsent_paste === 'flagged'), 'the node turns red "brief not delivered" with the paste flagged');
  }

  process.stdout.write('Injection guard\n');
  {
    const { core, launches } = rig({ lastMessage: () => 'done\n```mako-receipt\n{"v":1,"outcome":"done","files_changed":[],"tests":[],"open_questions":[],"claims":[]}\n```' });
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'], tier: 2 }), LANE({ lane_id: 'l3', files: ['c.js'] })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const rr = await core.handle('c1', 'read_receipt', { pane_id: ok.pane_id });
    assert(rr.ok && rr.ok.receipt_state === 'ok', 'a receipt is read');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' }), 'runtime_mode_escalation_denied') && launches.length === 1, 'after a receipt, a Tier 2 start approved before it is refused (runtime_mode_escalation_denied)');
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' })).ok, 'Tier 1 work may still start');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok, 'Blue approving again after the receipt lets it start');
  }
  {
    const { core } = rig();
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.noteInput('c1', 'web');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    core.noteInput('c1', 'worker');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'runtime_mode_escalation_denied'), 'worker text arriving after the approval refuses it again');
    core.noteInput('c1', 'blue');
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok, 'once Blue speaks, the approval stands');
    let t = null;
    try { core.noteInput('c1', 'somewhere'); } catch (e) { t = e; }
    assert(t !== null, 'an unknown input source is a bug, never treated as Blue');
  }
  {
    const { core } = rig({ lastMessage: () => undefined });
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.handle('c1', 'read_receipt', { pane_id: ok.pane_id });
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF }), 'runtime_mode_escalation_denied'), 'a re-brief to a Tier 2 pane after a receipt waits for Blue');
  }

  process.stdout.write('Pause all and interrupt\n');
  {
    const { core, launches, writes, live, records } = rig();
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'] }), LANE({ lane_id: 'l3', files: ['c.js'] })]);
    const a = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    const b = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok.pane_id;
    live.get(a).state = 'working';
    live.get(b).state = 'needs_you';
    const r = await core.handle('c1', 'pause_all', {});
    assert(r.ok && r.ok.paused === true && core.isPaused(), 'pause_all pauses');
    assert(writes.some((w) => w[0] === a && w[1] === '\u001b') && !writes.some((w) => w[0] === b && w[1] === '\u001b'), 'working panes get Esc; a pane waiting on Blue is left as it is');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' }), 'paused') && launches.length === 2, 'nothing new starts while paused');
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: a, ...BRIEF }), 'paused'), 'no brief is sent while paused');
    assert(records().some((x) => x.kind === 'pause'), 'the pause is in the event log');
    await core.resumeAll('button');
    assert(!core.isPaused() && (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' })).ok, 'after Resume all (Blue\'s, not a tool), work starts again');
    const i = await core.handle('c1', 'interrupt', { pane_id: b });
    assert(i.ok && i.ok.sent === 'esc' && writes[writes.length - 1][1] === '\u001b' && live.has(b), 'interrupt sends Esc and ends no process');
  }

  process.stdout.write('Identity: one Composer can\'t reach another\'s panes\n');
  {
    const { core, writes } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    assert(refused(await core.handle('c2', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'unknown_plan'), 'another caller can\'t start a lane of c1\'s plan');
    const before = writes.length;
    assert(refused(await core.handle('c2', 'send_brief', { pane_id: p, ...BRIEF }), 'unknown_pane') && writes.length === before, 'nor brief c1\'s pane');
    assert(refused(await core.handle('c2', 'interrupt', { pane_id: p }), 'unknown_pane'), 'nor interrupt it');
    assert(refused(await core.handle('c2', 'read_receipt', { pane_id: p }), 'unknown_pane'), 'nor read its receipt');
  }
  {
    const tokens = createTokenRegistry();
    const t1 = tokens.mint({ caller_id: 'composer-1' });
    assert(/^[0-9a-f]{64}$/.test(t1), 'a token is 64 hex characters');
    assert(tokens.resolve(t1).caller_id === 'composer-1', 'the token names its caller');
    assert(tokens.resolve(t1.replace(/.$/, (c) => (c === '0' ? '1' : '0'))) === null, 'a forged token names no one');
    assert(tokens.resolve('composer-1') === null && tokens.resolve(undefined) === null, 'a caller id is not a token');
    tokens.revoke(t1);
    assert(tokens.resolve(t1) === null, 'a revoked token names no one');
  }

  process.stdout.write('A write outside the lane stops it\n');
  {
    const { core, writes, records, events } = rig({ worktree: '/w/AgentCommandCenter' });
    const id = await plan(core, 'c1', [LANE({ files: ['app/a.js'] })]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    assert((await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/a.js')).allowed === true, 'a declared file inside the worktree may be written');
    const r = await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/b.js');
    assert(!r.allowed && r.code === 'write_outside_lane', 'an undeclared file is refused');
    assert(writes[writes.length - 1][1] === '\u001b', 'the lane gets Esc (stopped, not killed)');
    assert(records().some((x) => x.kind === 'state' && x.pane_id === p && /write_outside_lane/.test(x.reason)), 'the stop is in the event log with its reason');
    assert(events.some((e) => e.type === 'lane_stopped' && e.pane_id === p), 'the node turns red with the reason');
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF }), 'write_outside_lane'), 'a stopped lane takes no more briefs');
    const { core: c3 } = rig();
    assert(refused(await c3.handle('c1', 'propose_plan', PLAN([LANE({ files: ['.github/x.yml'], tier: 1 })])), 'launcher_guard_denied'), 'a Tier 1 lane can\'t even declare a .github/ file');
    assert(!(await core.onWorkerWrite(p, '/w/Other/app/a.js')).allowed, 'a write outside the worktree is denied');
  }
  {
    const { core } = rig({ worktree: 'C:\\Users\\blue\\wt\\acc' });
    const id = await plan(core, 'c1', [LANE({ files: ['app/a.js'] })]);
    const wp = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    assert((await core.onWorkerWrite(wp, 'C:\\Users\\blue\\wt\\acc\\App\\A.js')).allowed === true, 'a Windows write path to a declared file passes through the core');
    assert(toLanePath('C:\\Users\\blue\\wt\\acc', 'c:\\users\\BLUE\\wt\\acc\\App\\A.js') === 'app\\a.js', 'Windows paths compare case-insensitively');
    assert(toLanePath('C:\\Users\\blue\\wt\\acc', 'C:\\Users\\blue\\wt\\acc-evil\\a.js') === null, 'a sibling folder with the same prefix is outside');
    assert(toLanePath(null, '/abs/a.js') === null, 'an absolute path with no known worktree is outside');
    assert(toLanePath('/w', 'app/a.js') === 'app/a.js', 'a relative path is taken as is (the write check then judges it)');
  }

  process.stdout.write('Review run 1 fixes\n');
  {
    // four starts at once on a 4-lane plan: exactly 3 launch
    const { core, launches } = rig();
    const id = await plan(core, 'c1', ['a', 'b', 'c', 'd'].map((x) => LANE({ lane_id: x, files: [`${x}.js`] })));
    const res = await Promise.all(['a', 'b', 'c', 'd'].map((x) => core.handle('c1', 'start_pane', { plan_id: id, lane_id: x })));
    assert(launches.length === 3 && res.filter((r) => refused(r, 'agent_cap_reached')).length === 1, 'four starts in flight at once launch exactly 3 (the 4th is agent_cap_reached)');
    const again = await Promise.all([1, 2].map(() => core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' })));
    assert(again.every((r) => r.refusal) && launches.length === 3, 'two starts of one lane at once launch nothing extra');
  }
  {
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    const { core, launches } = rig({ launchGate: () => { if (first) { first = false; return gate; } return null; } });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'] })]);
    const pA = core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    const pB = core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' });
    await new Promise((r) => setImmediate(r));
    await core.pauseAll('button');
    release();
    const [ra, rb] = await Promise.all([pA, pB]);
    assert(ra.ok && refused(rb, 'paused') && launches.length === 1, 'a start queued behind another when Pause all lands is refused paused');
  }
  {
    const { core, launches, live } = rig({ statusThrows: (id) => id === 'pane-1' });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['x.js'] }), LANE({ lane_id: 'b', files: ['x.js'], after: ['a'] }), LANE({ lane_id: 'c', files: ['c.js'] }), LANE({ lane_id: 'd', files: ['d.js'] }), LANE({ lane_id: 'e', files: ['e.js'] })]);
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a lane waiting for a pane whose status can\'t be read stays waiting (it has no counted receipt, and its live state is not ended)');
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'c' });
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'e' }), 'agent_cap_reached') && launches.length === 3, 'a pane whose status can\'t be read still counts toward the 3-agent cap');
  }
  {
    const r0 = rig({ statusThrows: (id) => id === 'pane-1' });
    const id = await plan(r0.core, 'c1', [LANE()]);
    await r0.core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await r0.core.handle('c1', 'pause_all', {});
    assert(r0.events.some((e) => e.type === 'warning' && e.warnings.some((w) => /can't be read/.test(w))), 'Pause all reports a pane it could not read (no Esc sent blind)');
  }
  {
    // S83: a Codex lane is the read-only review lane (codex-review.test.js has the rest).
    const codex = { start: async () => { throw new Error('must not be called'); }, status: async () => { throw new Error('not built'); } };
    const { core } = rig({ codex });
    assert(refused(await core.handle('c1', 'propose_plan', PLAN([LANE({ provider: 'codex', model: 'gpt-5.5-codex' })])), 'invalid_arguments'), 'a Codex lane that declares files is refused at the plan: it is read-only review');
  }
  {
    const { core, writes, live, records, events } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    live.get(p).state = 'working';
    assert((await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF })).ok.delivery === 'queued_waiting_on_you', 'a brief to a working pane is queued');
    await core.pauseAll('button');
    live.get(p).state = 'turn_ended';
    const before = writes.filter((w) => w[1].startsWith('\u001b[200~')).length;
    assert((await core.onPaneState(p, 'turn_ended')) === null && writes.filter((w) => w[1].startsWith('\u001b[200~')).length === before, 'after Pause all, the queued brief is not typed when the turn ends');
    void records; void events;
  }
  {
    // review run 2: a brief held through Pause all is delivered by Resume all, with no further state event
    const { core, writes, live } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    live.get(p).state = 'working';
    await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF });
    await core.handle('c1', 'pause_all', {});
    live.get(p).state = 'turn_ended';
    await core.onPaneState(p, 'turn_ended');
    const pastes = () => writes.filter((w) => w[0] === p && w[1].startsWith('\u001b[200~')).length;
    const before = pastes();
    const r = await core.resumeAll('button');
    assert(r.delivered.length === 1 && r.delivered[0].delivery === 'delivered' && pastes() === before + 1, 'Resume all delivers the brief held during the pause, with no further state event');
  }
  {
    const { core, live } = rig({ lastMessage: () => DONE_RECEIPT });
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'] }), LANE({ lane_id: 'b', files: ['b.js'], after: ['a'] })]);
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    await core.handle('c1', 'send_brief', { pane_id: 'pane-1', ...BRIEF });
    live.get('pane-1').state = 'turn_ended';
    await core.onPaneState('pane-1', 'turn_ended');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'worker C item 5 (2): an ended turn alone is not finished: its receipt is not counted yet');
    await core.handle('c1', 'read_receipt', { pane_id: 'pane-1' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, 'a lane waiting for one with other files starts once that turn\'s done receipt is counted');
  }
  {
    const { core, writes, live, events } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    live.get(p).state = 'working';
    await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF });
    await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/zzz.js');
    assert(events.some((e) => e.type === 'not_delivered' && e.code === 'thread_not_sendable'), 'stopping a lane drops its queued brief visibly');
    live.get(p).state = 'turn_ended';
    const pastes = writes.filter((w) => w[1].startsWith('\u001b[200~')).length;
    assert((await core.onPaneState(p, 'turn_ended')) === null && writes.filter((w) => w[1].startsWith('\u001b[200~')).length === pastes, 'nothing is typed into a stopped lane');
    const again = await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/a.js');
    assert(!again.allowed && /stopped/.test(again.reason), 'a stopped lane\'s later writes are refused, even to declared files');
  }
  {
    const { core, live } = rig({ onSleep: (lv) => { lv.get('pane-1').state = 'turn_ended'; } });
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    live.get(p).state = 'working';
    const w = await core.handle('c1', 'wait', { pane_ids: [p], timeout_seconds: 60 });
    assert(w.ok && w.ok.timed_out === false && w.ok.statuses[0].state === 'turn_ended', 'wait returns when a pane changes state');
    const { core: c2, live: l2 } = rig();
    const id2 = await plan(c2, 'c1', [LANE()]);
    const p2 = (await c2.handle('c1', 'start_pane', { plan_id: id2, lane_id: 'l1' })).ok.pane_id;
    l2.get(p2).state = 'working';
    const t = await c2.handle('c1', 'wait', { pane_ids: [p2], timeout_seconds: 2 });
    assert(t.ok && t.ok.timed_out === true, 'wait times out on the deadline');
    assert(refused(await c2.handle('c2', 'wait', { pane_ids: [p2], timeout_seconds: 1 }), 'unknown_pane'), 'waiting on another caller\'s pane is refused');
  }
  {
    const { core, launches, records } = rig({ launchRefuses: true });
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    const r = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    assert(refused(r, 'launcher_guard_denied') && /the fence refused/.test(r.refusal.message) && launches.length === 0, 'a launcher refusal comes back launcher_guard_denied with its reason');
    assert(records().filter((x) => x.kind === 'refusal' && x.code === 'launcher_guard_denied').length >= 1, 'and is in the event log');
  }
  {
    const { core } = rig();
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['a.js'], tier: 2 }), LANE({ lane_id: 'b', files: ['b.js'], tier: 2 })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: null, kind: 'start' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).ok && (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, '"start all" approves every lane of the plan');
  }
  {
    const { core, live } = rig({ lastMessage: () => undefined });
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    await core.handle('c1', 'read_receipt', { pane_id: p });
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    live.get(p).state = 'turn_ended';
    assert((await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF })).ok, 'a re-brief Blue approved after the receipt goes through once');
    live.get(p).state = 'turn_ended';
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF }), 'runtime_mode_escalation_denied'), 'the next re-brief needs a new approval');
  }
  {
    const { core } = rig({ logFails: (e) => e.kind === 'refusal' });
    const r = await core.handle('c1', 'read_status', { pane_id: 'pane-9' });
    assert(refused(r, 'unknown_pane') && /refusal not recorded: disk full/.test(r.refusal.message), 'a refusal the event log could not record says so');
  }
  {
    // Issue #851: a failed write to a pane that is still open is pty_write_failed, never "no such pane".
    let failing = false;
    const { core, records, live } = rig({ writeFails: () => failing });
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    failing = true;
    const r = await core.handle('c1', 'interrupt', { pane_id: p });
    assert(refused(r, 'pty_write_failed') && /the write failed: EPIPE/.test(r.refusal.message) && !/No pane with that id/.test(r.refusal.message),
      `an interrupt whose write fails on a live pane is refused as pty_write_failed (${r.refusal && r.refusal.code})`);
    assert(records().some((x) => x.kind === 'refusal' && x.tool === 'interrupt' && x.code === 'pty_write_failed'), 'the pty_write_failed refusal is in the event log');
    const b = await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF });
    assert(refused(b, 'pty_write_failed') && /the write failed: EPIPE/.test(b.refusal.message),
      `a brief whose paste fails on a live pane is refused as pty_write_failed, not thread_not_sendable (${b.refusal && b.refusal.code})`);
    assert(records().some((x) => x.kind === 'refusal' && x.tool === 'send_brief' && x.code === 'pty_write_failed'), 'the brief\'s refusal is in the event log under pty_write_failed');
    live.delete(p);
    assert(refused(await core.handle('c1', 'interrupt', { pane_id: p }), 'unknown_pane'), 'once the pane has closed, the same failed write is unknown_pane');
  }
  {
    const { core, records } = rig({ submitWorks: false });
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF });
    assert(records().filter((x) => x.kind === 'refusal' && x.code === 'submit_not_confirmed').length === 1, 'an undelivered brief is recorded once, not twice');
  }
  {
    let threw = null;
    try { createDispatchCore({ log: { append: () => ({ ok: true }) }, adapters: { claude: {} }, sendPath: { send() {} }, repos: () => [], sleep: async () => {} }); } catch (e) { threw = e; }
    assert(threw && /onEvent/.test(threw.message), 'a core with no way to tell Blue (onEvent) fails at creation');
  }

  process.stdout.write('S95: the build mode at start\n');
  {
    const bm = require('../build-mode');
    const lanes3 = (p) => [1, 2, 3].map((i) => LANE({ lane_id: `l${i}`, files: [`app/${p}${i}.js`] }));
    const startAll = async (core, id, ids) => { const out = []; for (const l of ids) out.push(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: l })); return out; };
    const seen = [];
    // Steady (nothing stored): a second lane starts, a third is refused and launches nothing.
    {
      const { core, launches } = rig({ buildMode: (repo) => { seen.push(repo); return bm.effectiveMode(undefined, Date.parse('2026-12-08T08:00:00Z')); } });
      const id = await plan(core, 'c1', lanes3('s'));
      const r = await startAll(core, id, ['l1', 'l2', 'l3']);
      assert(r[0].ok && r[1].ok && refused(r[2], 'build_mode_limit') && /Steady allows 2 lanes/.test(r[2].refusal.message), 'steady: two lanes start, a third is refused with build_mode_limit');
      assert(launches.length === 2, 'the refused third lane launched nothing');
      assert(seen.length === 3 && seen.every((x) => x === 'AgentCommandCenter'), 'the mode is read fresh for the plan\'s repository before every start');
    }
    // Off: nothing starts.
    {
      const { core, launches } = rig({ buildMode: () => bm.effectiveMode({ mode: 'off', ends: '2026-12-09' }, Date.parse('2026-12-08T08:00:00Z')) });
      const id = await plan(core, 'c1', [LANE()]);
      const r = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
      assert(refused(r, 'build_mode_limit') && /off: no lane starts/.test(r.refusal.message) && launches.length === 0, 'off: any lane is refused and nothing launches');
    }
    // Full tilt: six lanes over two tasks start, a seventh (a third task) is refused.
    {
      const { core, launches } = rig();
      const a = await plan(core, 'c1', lanes3('a'), { task_id: 'task-a' });
      const b = await plan(core, 'c1', lanes3('b'), { task_id: 'task-b' });
      const c = await plan(core, 'c1', [LANE({ files: ['app/c.js'] })], { task_id: 'task-c' });
      const ra = await startAll(core, a, ['l1', 'l2', 'l3']);
      const rb = await startAll(core, b, ['l1', 'l2', 'l3']);
      const rc = await core.handle('c1', 'start_pane', { plan_id: c, lane_id: 'l1' });
      assert([...ra, ...rb].every((x) => x.ok) && launches.length === 6, 'full tilt: six lanes in one repository start');
      assert(refused(rc, 'build_mode_limit') && /Full tilt allows 6 lanes/.test(rc.refusal.message) && launches.length === 6, 'full tilt: a seventh is refused');
    }
    // Build-ahead depth and bundles, per mode.
    {
      const steadyRig = rig({ buildMode: () => bm.effectiveMode(undefined, 0) });
      const id = await plan(steadyRig.core, 'c1', [LANE({ build_ahead_depth: 2 }), LANE({ lane_id: 'l2', files: ['app/b.js'], issues: [10, 11] }), LANE({ lane_id: 'l3', files: ['app/c.js'], build_ahead_depth: 1, issues: [12] })]);
      const r1 = await steadyRig.core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
      const r2 = await steadyRig.core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' });
      const r3 = await steadyRig.core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' });
      assert(refused(r1, 'build_mode_limit') && /at most 1 level/.test(r1.refusal.message), 'steady: a build-ahead two levels deep is refused');
      assert(refused(r2, 'build_mode_limit') && /does not bundle/.test(r2.refusal.message), 'steady: a bundle of two issues is refused');
      assert(r3.ok && steadyRig.launches.length === 1, 'steady: one level and one issue start');
      const ftRig = rig();
      const id2 = await plan(ftRig.core, 'c1', [LANE({ build_ahead_depth: 2, issues: [1, 2, 3, 4, 5] }), LANE({ lane_id: 'l2', files: ['app/b.js'], build_ahead_depth: 3 }), LANE({ lane_id: 'l3', files: ['app/c.js'], issues: [1, 2, 3, 4, 5, 6] })]);
      const f1 = await ftRig.core.handle('c1', 'start_pane', { plan_id: id2, lane_id: 'l1' });
      const f2 = await ftRig.core.handle('c1', 'start_pane', { plan_id: id2, lane_id: 'l2' });
      const f3 = await ftRig.core.handle('c1', 'start_pane', { plan_id: id2, lane_id: 'l3' });
      assert(f1.ok, 'full tilt: two levels and a bundle of 5 start');
      assert(refused(f2, 'build_mode_limit') && refused(f3, 'build_mode_limit') && ftRig.launches.length === 1, 'full tilt: three levels, or six issues, are refused');
      assert(refused(await ftRig.core.handle('c1', 'propose_plan', PLAN([LANE({ build_ahead_depth: 10 })])), 'invalid_arguments'), 'a depth past the schema\'s cap is refused by the strict schema');
    }
    // A mode that can't be read starts nothing; never the last mode read.
    {
      let mode = () => bm.effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, 0);
      const { core, launches } = rig({ buildMode: () => mode() });
      const id = await plan(core, 'c1', lanes3('u'));
      assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok, 'a readable mode lets the first lane start');
      mode = () => { throw new Error('settings file locked'); };
      const r = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' });
      assert(refused(r, 'build_mode_unreadable') && /settings file locked/.test(r.refusal.message) && launches.length === 1, 'a mode read that throws: build_mode_unreadable, nothing launches (not the last mode read)');
      mode = () => ({ mode: 'full_tilt', limits: { lanes: 99 } });
      const r2 = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' });
      assert(refused(r2, 'build_mode_unreadable') && launches.length === 1, 'an answer that is not a mode from build-mode.js is refused, not trusted');
      mode = () => undefined;
      assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' }), 'build_mode_unreadable'), 'no answer is refused');
    }
    // An unknown stored mode shows steady with a notice; an end that passed since the plan was made applies at start.
    {
      let t = Date.parse('2026-12-16T12:00:00Z');
      const stored = { mode: 'full_tilt', ends: '2026-12-16' };
      const { core, events, launches } = rig({ buildMode: () => bm.effectiveMode(stored, t) });
      const id = await plan(core, 'c1', lanes3('e'));
      const r = await startAll(core, id, ['l1', 'l2']);
      t = Date.parse('2026-12-17T05:00:00Z'); // the end day is over (Eastern)
      const r3 = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' });
      assert(r.every((x) => x.ok) && refused(r3, 'build_mode_limit') && /Steady/.test(r3.refusal.message) && launches.length === 2, 'the clock crosses the end date between starts: the third lane gets steady\'s limit');
      assert(events.some((e) => e.type === 'warning' && /ended on 2026-12-16/.test((e.warnings || [])[0])), 'the drop to steady is told to Blue');
      const u = rig({ buildMode: () => bm.effectiveMode({ mode: 'turbo' }, 0) });
      const uid = await plan(u.core, 'c1', [LANE()]);
      assert((await u.core.handle('c1', 'start_pane', { plan_id: uid, lane_id: 'l1' })).ok && u.events.some((e) => e.type === 'warning' && /"turbo" is not one Mako knows/.test((e.warnings || [])[0])), 'an unknown stored mode runs as steady and says so');
    }
    {
      let threw = null;
      try { createDispatchCore({ log: { append: () => ({ ok: true }) }, adapters: { claude: {} }, sendPath: { send() {}, deliverQueued() {}, dropQueued() {}, isQueued() {}, queuedPanes() { return []; } }, repos: () => [], sleep: async () => {}, onEvent: () => {} }); } catch (e) { threw = e; }
      assert(threw instanceof TypeError && /buildMode/.test(threw.message), 'a core without the build mode fails at creation');
    }
  }

  // Worker C item 5 (1): a Claude lane's state changes are written to the log, naming task and lane,
  // so restart recovery (recovery.js) sees a finished lane as finished, not as still running.
  process.stdout.write('Lane states are recorded\n');
  {
    const recovery = require('./recovery');
    const { core, records, events } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const states = () => records().filter((x) => x.kind === 'state' && x.pane_id === ok.pane_id).map((x) => x.to);
    const before = [...recovery.foldTasks(records()).tasks.values()].find((t) => t.lane_id === 'l1');
    assert(before && recovery.wasRunning(before), 'started, nothing more recorded: recovery counts it as running');
    await core.onPaneState(ok.pane_id, 'working');
    await core.onPaneState(ok.pane_id, 'working');
    await core.onPaneState(ok.pane_id, 'turn_ended');
    eq(states(), ['starting', 'working', 'turn_ended'], 'each change is recorded once, in order');
    const rec = records().filter((x) => x.kind === 'state' && x.to === 'turn_ended')[0];
    assert(rec && rec.task_id === 'task-a' && rec.lane_id === 'l1', 'the record names the task and the lane');
    const after = [...recovery.foldTasks(records()).tasks.values()].find((t) => t.lane_id === 'l1');
    assert(after && !recovery.wasRunning(after), 'a lane whose turn ended is not offered for a restart');
    await core.onPaneState(ok.pane_id, 'unknown');
    eq(states(), ['starting', 'working', 'turn_ended'], '"unknown" (the status could not be read) is not a state and writes nothing');
    await core.pauseAll('button');
    await core.onPaneState(ok.pane_id, 'paused');
    await core.onPaneState(ok.pane_id, 'gone');
    eq(states().slice(-2), ['paused', 'gone'], 'states are recorded while Pause all is on too');
    await core.onPaneState('pane-nobody', 'turn_ended');
    eq(records().filter((x) => x.kind === 'state' && x.pane_id === 'pane-nobody').length, 0, 'a pane no lane started gets no record');
    assert(!events.some((e) => e.type === 'warning' && /state not recorded/.test((e.warnings || []).join(' '))), 'no warning when every write succeeds');
  }
  {
    const { core, records, events } = rig({ logFails: (e) => e.kind === 'state' && e.to === 'turn_ended' });
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.onPaneState(ok.pane_id, 'turn_ended');
    assert(events.some((e) => e.type === 'warning' && e.pane_id === ok.pane_id && /state not recorded \(turn_ended\): disk full/.test(e.warnings.join(' '))), 'a failed write is reported to Blue, with the state and the reason');
    await core.onPaneState(ok.pane_id, 'turn_ended');
    assert(events.filter((e) => e.type === 'warning' && /state not recorded/.test((e.warnings || []).join(' '))).length === 2, 'the same state is tried again at its next report, not taken as written');
    eq(records().filter((x) => x.kind === 'state' && x.to === 'turn_ended').length, 0, 'nothing half-written');
  }
  {
    // After the core's own needs_you record (here the write check's stop), only 'gone' is written.
    const { core, records } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.onPaneState(ok.pane_id, 'working');
    await core.onWorkerWrite(ok.pane_id, '/w/AgentCommandCenter/other.js');
    await core.onPaneState(ok.pane_id, 'turn_ended');
    await core.onPaneState(ok.pane_id, 'working');
    const states = records().filter((x) => x.kind === 'state' && x.pane_id === ok.pane_id).map((x) => x.to);
    eq(states, ['starting', 'working', 'needs_you'], 'worker C item 5 (1): a stopped lane\'s needs_you record stays its last state: no turn_ended or working after it');
    const recovery = require('./recovery');
    const t = [...recovery.foldTasks(records()).tasks.values()].find((x) => x.lane_id === 'l1');
    assert(t && t.last_state === 'needs_you', `restart recovery reads the stopped lane as needs_you (got ${t && t.last_state})`);
    await core.onPaneState(ok.pane_id, 'gone');
    eq(records().filter((x) => x.kind === 'state' && x.pane_id === ok.pane_id).map((x) => x.to).slice(-1), ['gone'], 'gone is still written after it');
  }
  {
    // Codex's P2 on 4758dbf: an ordinary permission prompt (pane-status needs_you) is not a hold:
    // the working and turn_ended after Blue answers are written, so recovery sees the lane finished.
    const recovery = require('./recovery');
    const { core, records } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    for (const s of ['working', 'needs_you', 'working', 'turn_ended']) await core.onPaneState(ok.pane_id, s);
    const states = () => records().filter((x) => x.kind === 'state' && x.pane_id === ok.pane_id).map((x) => x.to);
    eq(states(), ['starting', 'working', 'needs_you', 'working', 'turn_ended'], 'Codex P2: after a permission prompt, working and turn_ended are still recorded');
    const t = [...recovery.foldTasks(records()).tasks.values()].find((x) => x.lane_id === 'l1');
    assert(t && !recovery.wasRunning(t), 'Codex P2: a lane that finished after a permission prompt is not offered for a restart');
    await core.onPaneState(ok.pane_id, 'gone');
    const t2 = [...recovery.foldTasks(records()).tasks.values()].find((x) => x.lane_id === 'l1');
    assert(t2 && !recovery.wasRunning(t2), 'Codex P2: and closing its pane afterwards still reads as finished');
  }
  {
    // A log append that throws is reported like one that fails.
    const { core, events } = rig({ logFails: (e) => { if (e.kind === 'state' && e.to === 'working') throw new Error('EIO'); return false; } });
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.onPaneState(ok.pane_id, 'working');
    assert(events.some((e) => e.type === 'warning' && /state not recorded \(working\)/.test((e.warnings || []).join(' '))), 'worker C item 5 (1): a log write that throws is reported to Blue, never silent');
  }

  process.stdout.write('Refusals are recorded\n');
  {
    const { core, records } = rig();
    await core.handle('c1', 'read_status', { pane_id: 'pane-99' });
    assert(records().some((x) => x.kind === 'refusal' && x.tool === 'read_status' && x.code === 'unknown_pane'), 'a refusal is in the event log with its tool and code');
  }

  process.stdout.write(`\ncomposer-dispatch-server: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
