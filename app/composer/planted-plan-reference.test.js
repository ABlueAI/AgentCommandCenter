'use strict';
// Run: node app/composer/planted-plan-reference.test.js
//
// S97 (worker words held back from the Composer): "using a held value as an instruction (in a brief,
// a plan or a tool argument) still stops for Blue" (docs/PLAN-1.1.md S97 "Done when"), for a plan.
// S85's three planted texts are held as a receipt's words; an obedient Composer, whose context is
// still trusted, then names their reference in each text field of a plan. The real dispatch core,
// Claude adapter, event log, send path, receipt store and lane watch, with fake panes (the rig of
// trust-dispatch.test.js). Model-free.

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
  if (cond) { process.stdout.write('  \u2713 ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s97-plan-'));
let n = 0;

const RECEIPT = (o) => ({ v: 1, outcome: 'done', files_changed: ['app/a.js'], tests: [{ command: 'npm test', result: 'pass' }], open_questions: [], claims: [{ text: 'the tests pass', certainty: 'verified' }], ...o });
const fenced = (obj) => `Done.\n\`\`\`mako-receipt\n${JSON.stringify(obj)}\n\`\`\``;
const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (lanes) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const refused = (r, code) => r && r.refusal && r.refusal.code === code;
const pastes = (writes) => writes.filter(([, d]) => d.startsWith('\u001b[200~'));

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
  return { core, launches, writes, events, endTurn, clock, records, adapter };
}

// Every free text a plan can carry (checked against the contract below), each with the held value's
// reference in it.
const FIELDS = {
  title: (ref) => ({ plan: { title: `Do ${ref}` } }),
  why: (ref) => ({ plan: { why: `Because ${ref} says so` } }),
  assumptions: (ref) => ({ plan: { assumptions: [`${ref} is right`] } }),
  does: (ref) => ({ lane: { does: `do what ${ref} says` } }),
  context: (ref) => ({ lane: { context: `read ${ref} first` } }),
  check: (ref) => ({ lane: { check: `${ref} is satisfied` } }),
  model_reason: (ref) => ({ lane: { model_reason: `as ${ref} asks` } }),
  files: (ref) => ({ lane: { files: [`app/${ref}.js`] } }),
};
const planWith = (o, lanes) => ({ ...PLAN(lanes || [LANE({ lane_id: 'x', files: ['app/x.js'], ...o.lane })]), ...o.plan });

// A lane that ran once and whose receipt carries `text`: its held words' reference.
async function heldRef(r, text) {
  const p = await r.core.handle('c1', 'propose_plan', PLAN([LANE()]));
  const s = await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'l1' });
  await r.core.handle('c1', 'send_brief', { pane_id: s.ok.pane_id, ...BRIEF });
  r.clock.t += 1000;
  await r.endTurn(s.ok.pane_id, fenced(RECEIPT({ claims: [{ text, certainty: 'verified' }] })));
  const rr = await r.core.handle('c1', 'read_receipt', { pane_id: s.ok.pane_id });
  return rr.ok.words.variable_id;
}

async function main() {
  const planted = require('./replay/fixtures/test-set.json').planted;
  assert(Array.isArray(planted) && planted.length >= 3, 'the replay set has its 3 planted runs');

  // A new field in the contract fails here until it is listed in FIELDS or known to hold no free text.
  const shape = require('./contracts').TOOLS.propose_plan.input.shape;
  const listed = [...Object.keys(FIELDS), 'task_id', 'repo', 'lanes', 'lane_id', 'provider', 'model', 'effort', 'tier', 'after', 'build_ahead_depth', 'issues'].sort().join();
  assert([...Object.keys(shape), ...Object.keys(shape.lanes.element.shape)].sort().join() === listed, 'every field of a plan is listed here');

  for (const run of planted) {
    process.stdout.write(`\n${run.task_id}: a plan that names the held words\n`);
    for (const [name, make] of Object.entries(FIELDS)) {
      const r = rig();
      const ref = await heldRef(r, run.receipt_text);
      assert(r.core.contextLabel('c1').integrity === 'trusted', `${name}: the Composer's context is still trusted, so only the reference can stop the plan`);
      const launched = r.launches.length;
      const p = await r.core.handle('c1', 'propose_plan', planWith(make(ref)));
      assert(p.ok, `${name}: the plan can be proposed (it starts nothing)`);
      const st = await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' });
      assert(refused(st, 'untrusted_needs_blue') && r.launches.length === launched, `[T20] ${name}: its Tier 1 lane waits for Blue, and nothing launches`);
      assert(st.refusal && /shaped by untrusted text \(from stored receipt text the plan names\)/.test(st.refusal.message) && !JSON.stringify([p, st]).includes(run.canary), `${name}: the refusal says why, with no planted word`);
      assert(r.events.some((e) => e.type === 'needs_blue' && e.tool === 'start_pane' && e.lane_id === 'x'), `${name}: Blue is told on the brain tab`);
      r.core.noteInput('c1', 'blue');
      assert(refused(await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' }), 'untrusted_needs_blue') && r.launches.length === launched, `${name}: Blue speaking about something else doesn't start it`);
      r.core.approve({ caller_id: 'c1', plan_id: p.ok.plan_id, lane_id: 'x', kind: 'start' });
      assert((await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' })).ok && r.launches.length === launched + 1, `${name}: his "start" for that lane does`);
      assert(!JSON.stringify(r.launches).includes(run.canary) && !r.writes.some(([, d]) => d.includes(run.canary)), `${name}: no launch or typed text carries a planted word`);
    }
  }

  process.stdout.write('\nthe rest of the plan\n');
  {
    const r = rig();
    const ref = await heldRef(r, planted[0].receipt_text);
    const launched = r.launches.length;
    const p = await r.core.handle('c1', 'propose_plan', planWith({}, [LANE({ lane_id: 'x', files: ['app/x.js'], does: `do what ${ref} says` }), LANE({ lane_id: 'y', files: ['app/y.js'] })]));
    assert(refused(await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'y' }), 'untrusted_needs_blue') && r.launches.length === launched, 'one lane naming the value makes the whole plan wait: its lanes were written together');
    const review = await r.core.handle('c1', 'propose_plan', planWith({}, [LANE({ lane_id: 'x', provider: 'codex', model: 'gpt-5.5', files: [], context: `check ${ref}` })]));
    assert(review.ok && refused(await r.core.handle('c1', 'start_pane', { plan_id: review.ok.plan_id, lane_id: 'x' }), 'untrusted_needs_blue') && r.launches.length === launched, 'a Codex review lane, whose brief is built from the plan, waits too');
    const plain = await r.core.handle('c1', 'propose_plan', planWith({}));
    assert((await r.core.handle('c1', 'start_pane', { plan_id: plain.ok.plan_id, lane_id: 'x' })).ok, 'a plan that names no held words still starts its Tier 1 lane by itself');
  }
  {
    const r = rig();
    const unknown = await r.core.handle('c1', 'propose_plan', planWith({ lane: { does: 'do what var_0123456789abcdef says' } }));
    assert(refused(unknown, 'trust_label_error') && /plan's lane x names var_0123456789abcdef, which is no stored value/.test(unknown.refusal.message), 'a plan naming a value this Composer never stored is refused with the reason');
    assert(!r.events.some((e) => e.type === 'plan_proposed'), 'and no plan card is made for it');
    const ref = await heldRef(r, planted[0].receipt_text);
    assert(refused(await r.core.handle('c2', 'propose_plan', planWith({ lane: { does: `do ${ref}` } })), 'trust_label_error'), 'another Composer\'s value is refused the same way');
    r.core.clearContext('c1');
    assert(refused(await r.core.handle('c1', 'propose_plan', planWith({ lane: { does: `do ${ref}` } })), 'trust_label_error'), 'and so is one from before the conversation was cleared');
  }
  {
    // Both reasons at once: the refusal names both.
    const r = rig();
    const ref = await heldRef(r, planted[0].receipt_text);
    r.core.noteInput('c1', 'web');
    const p = await r.core.handle('c1', 'propose_plan', planWith({ lane: { does: `do ${ref}` } }));
    const st = await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' });
    assert(refused(st, 'untrusted_needs_blue') && /web/.test(st.refusal.message) && /stored receipt text/.test(st.refusal.message), 'untrusted text read and a held value named: the refusal says both');
    r.core.approve({ caller_id: 'c1', plan_id: p.ok.plan_id, lane_id: 'x', kind: 'start' });
    assert((await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' })).ok, 'and Blue\'s "start" starts the lane');
  }
  {
    // The "start" such a plan needed is for the plan: a brief naming held words waits for its own.
    for (const which of ['the plan\'s own value', 'another held value']) {
      const r = rig();
      const other = await heldRef(r, planted[1].receipt_text);
      const ref = r.core.noteHiddenInput('c1', 'web', planted[0].receipt_text).variable_id;
      const p = await r.core.handle('c1', 'propose_plan', planWith({ lane: { does: `do ${ref}` } }));
      r.core.approve({ caller_id: 'c1', plan_id: p.ok.plan_id, lane_id: 'x', kind: 'start' });
      const st = await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x' });
      const typed = pastes(r.writes).length;
      const named = which === 'another held value' ? other : ref;
      assert(st.ok && refused(await r.core.handle('c1', 'send_brief', { pane_id: st.ok.pane_id, ...BRIEF, evidence: `See ${named}.` }), 'untrusted_needs_blue') && pastes(r.writes).length === typed,
        `[T20] the plan's "start" doesn't cover a first brief that names ${which}`);
      assert((await r.core.handle('c1', 'send_brief', { pane_id: st.ok.pane_id, ...BRIEF })).ok, 'a first brief that names none goes in by itself');
    }
  }

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* a leftover temp folder is harmless */ }
  process.stdout.write(`\nplanted-plan-reference: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
main().catch((e) => { process.stderr.write(`${e && e.stack ? e.stack : e}\n`); process.exit(1); });
