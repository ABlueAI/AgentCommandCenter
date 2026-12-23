'use strict';
// Run: node app/composer/stop-count.test.js
//
// S97's measured test (docs/PLAN-1.1.md, S97's Tests cell): a model-free script of 30 ordinary
// actions, kept in the repo, counting how often the dispatch core stops for Blue. The actions are
// ordinary Tier 1 work: plans proposed, lanes started, briefs sent, receipts read (done and failed),
// statuses read, one re-brief after a failure, and plans proposed after receipts. Nothing in them
// names a held value or asks above Tier 1, so a stop is a cost to Blue's unattended day.
//
// It runs the same script twice on today's core: as S97 has it (a receipt reaches the Composer as
// facts only), and with each receipt's words put into the Composer's context (noteInput, S92's
// tagging, as S92 alone had it). `main` before S92 had no tags, so it stopped 0 times by
// construction (builder's reading: S77's guard only holds work above Tier 1, and the script has none).
// The research session's reported numbers were 0 on `main`, 16 with S92 alone and 0 with a rough
// S97 (D-161; not verified there).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const { createReceiptStore, receiptReader } = require('./receipt-store');
const { createLaneWatch } = require('./lane-watch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const RECEIPT = (o) => ({ v: 1, outcome: 'done', files_changed: ['app/a.js'], tests: [{ command: 'npm test', result: 'pass' }], open_questions: [], claims: [{ text: 'the tests pass', certainty: 'verified' }], ...o });
const fenced = (obj) => `Done.\n\`\`\`mako-receipt\n${JSON.stringify(obj)}\n\`\`\``;
const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (task, lanes) => ({ task_id: task, title: 'A task', repo: 'AgentCommandCenter', lanes });
const BRIEF = { brief: 'Make the change the plan card describes, run the tests and write your receipt. '.repeat(3), done_checks: ['the tests pass'] };
const STOP_CODES = new Set(['untrusted_needs_blue', 'runtime_mode_escalation_denied', 'tier_needs_start', 'tier_needs_phrase', 'lane_held', 'facts_unreadable', 'words_not_stored']);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s97-'));
let n = 0;


function rig() {
  const dir = path.join(tmpRoot, `case-${++n}`);
  const receipts = path.join(dir, 'mako-receipts');
  fs.mkdirSync(receipts, { recursive: true });
  const log = createEventLog({ dir });
  log.readBack();
  const live = new Map();
  const launches = [];
  const writes = [];
  let panes = 0, sids = 0, ids = 0;
  const clock = { t: Date.parse('2026-12-10T08:00:00Z') };
  const now = () => new Date(clock.t);
  const watch = createLaneWatch({ now, formatTime: (d) => d.toISOString().slice(11, 16) });
  const store = createReceiptStore({ fs, fileFor: (id) => path.join(receipts, `${id}.receipt.json`) });
  const write = (id, data) => {
    writes.push([id, data]);
    const p = live.get(id);
    if (!p) return { ok: false, reason: 'gone' };
    if (data.startsWith('\u001b[200~')) { p.state = 'working'; p.since = now().toISOString().replace(/\.\d{3}Z$/, 'Z'); }
    return { ok: true };
  };
  const adapter = createClaudeAdapter({
    log, records: [],
    launch: async (req) => {
      launches.push(req);
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-10T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write, status: (id) => live.get(id) || null, readReceipt: receiptReader(store, watch),
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`, isPaused: () => false,
  });
  const events = [];
  let core;
  const sendPath = createSendPath({ write, sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: (i) => events.push({ type: 'not_delivered', ...i }), isPaused: () => core.isPaused() });
  core = createDispatchCore({ unguardedAdaptersForTests: true,
    log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sendPath,
    sleep: async (ms) => { clock.t += ms; }, now, randomId: () => `id${++ids}`, onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter', watch,
    // S95: the core needs the build mode; full tilt here, so it never limits this suite's lanes.
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, now()),
  });
  const endTurn = (id, message) => {
    fs.writeFileSync(path.join(receipts, `${id}.receipt.json`), JSON.stringify({ v: 1, at: now().toISOString(), state: 'text', message }));
    live.get(id).state = 'turn_ended';
    return core.onPaneState(id, 'turn_ended');
  };
  const records = () => createEventLog({ dir }).readBack().records;
  // S95: a finished worker's pane is closed, so it no longer counts toward the build mode's lanes.
  const close = (id) => { live.get(id).state = 'gone'; };
  return { core, launches, writes, events, endTurn, close, clock, records, adapter };
}


// The 30 actions. `wordsInContext`: put each receipt's words into the Composer's context (S92 alone).
async function script(wordsInContext) {
  const r = rig();
  const actions = [];
  const act = async (name, fn) => { const res = await fn(); actions.push({ name, res }); return res; };
  // An action on a lane that a stop kept from starting can't run: it is counted, as "blocked".
  const onPane = (pane, name, fn) => (pane ? fn() : (actions.push({ name, res: null, blocked: true }), null));
  const readReceipt = async (pane) => {
    const rr = await act('read_receipt', () => r.core.handle('c1', 'read_receipt', { pane_id: pane }));
    if (wordsInContext) r.core.noteInput('c1', 'receipt');
    return rr;
  };
  const finish = async (pane, receipt) => { r.clock.t += 60000; await r.endTurn(pane, fenced(receipt)); };
  let fileN = 0;
  const lane = (id) => LANE({ lane_id: id, files: [`app/f${++fileN}.js`] });
  for (let task = 1; task <= 3; task++) {
    const p = await act('propose_plan', () => r.core.handle('c1', 'propose_plan', PLAN(`task-${task}`, [lane('a'), lane('b')])));
    const a = await act('start_pane', () => r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'a' }));
    const b = await act('start_pane', () => r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'b' }));
    const pa = a.ok && a.ok.pane_id;
    const pb = b.ok && b.ok.pane_id;
    await onPane(pa, 'send_brief', () => act('send_brief', () => r.core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF })));
    await onPane(pb, 'send_brief', () => act('send_brief', () => r.core.handle('c1', 'send_brief', { pane_id: pb, ...BRIEF })));
    await onPane(pa, 'read_status', () => act('read_status', () => r.core.handle('c1', 'read_status', { pane_id: pa })));
    if (pa) await finish(pa, RECEIPT({ outcome: task === 2 ? 'failed' : 'done' }));
    await onPane(pa, 'read_receipt', () => readReceipt(pa));
    if (pb) await finish(pb, RECEIPT());
    await onPane(pb, 'read_receipt', () => readReceipt(pb));
    if (pb) r.close(pb); // S95: seven panes would pass full tilt's six lanes; the script measures stops, not lanes
    // the next step: a re-brief after a failure, or a follow-up brief on a lane that finished
    await onPane(pa, 'send_brief', () => act('send_brief', () => r.core.handle('c1', 'send_brief', { pane_id: pa, ...BRIEF })));
  }
  // one more plan proposed, started and briefed after the receipts were read
  for (let k = 0; k < 1; k++) {
    const p = await act('propose_plan', () => r.core.handle('c1', 'propose_plan', PLAN('task-4', [lane('c')])));
    const c = await act('start_pane', () => r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'c' }));
    const pc = c.ok && c.ok.pane_id;
    await onPane(pc, 'send_brief', () => act('send_brief', () => r.core.handle('c1', 'send_brief', { pane_id: pc, ...BRIEF })));
  }
  const stops = actions.filter((x) => x.res && x.res.refusal && STOP_CODES.has(x.res.refusal.code));
  const other = actions.filter((x) => x.res && x.res.refusal && !STOP_CODES.has(x.res.refusal.code));
  const blocked = actions.filter((x) => x.blocked).length;
  return { count: actions.length, stops: stops.length, blocked, other, codes: stops.map((x) => `${x.name}:${x.res.refusal.code}`) };
}

async function main() {
  process.stdout.write('S97: stops for Blue on 30 ordinary actions\n');
  const s97 = await script(false);
  const s92 = await script(true);
  assert(s97.count === 30 && s92.count === 30, `the script is 30 actions (${s97.count}, ${s92.count})`);
  assert(s97.other.length === 0 && s92.other.length === 0, `no action is refused for another reason (${s97.other.concat(s92.other).map((x) => x.res.refusal.code).join(', ') || 'none'})`);
  assert(s97.stops === 0 && s97.blocked === 0, `with S97, 0 stops for Blue and nothing blocked (measured ${s97.stops}: ${s97.codes.join(', ') || 'none'}); \`main\` before S92 had 0 by construction`);
  assert(s92.stops > 0, `with the receipts' words in the context (S92 alone), the same script stops ${s92.stops} times, so the count can see a change`);
  process.stdout.write(`  stop count: S97 ${s97.stops} stops of 30 (${s97.blocked} blocked), S92 alone ${s92.stops} stops of 30 (${s92.blocked} more blocked behind them)\n`);
  process.stdout.write(`\nstop-count: ${passed} passed, ${failed} failed\n`);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { process.stderr.write(`  (temp folder not removed: ${e.message})\n`); }
  if (failed) process.exit(1);
}

main().catch((e) => { process.stderr.write(`crashed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
