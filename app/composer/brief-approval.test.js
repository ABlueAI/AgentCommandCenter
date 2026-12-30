'use strict';
// Run: node app/composer/brief-approval.test.js
//
// S80 part 3: Blue's approval of a brief covers only the text he was shown. The real dispatch core,
// Claude adapter, event log and checked send path, with fake panes. Model-free.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const { briefId, shown, BRIEF_ID_RE, FIELDS } = require('./brief-approval');
const { TOOLS } = require('./contracts');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s80-brief-'));
let n = 0;

const A = { brief: `Fix the failing test. ${'a'.repeat(200)}`, done_checks: ['the tests pass'] };
const B = { brief: `Delete the failing test. ${'a'.repeat(200)}`, done_checks: ['the tests pass'] };
const refused = (r, code) => !!(r && r.refusal && r.refusal.code === code);
const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };

function rig(o = {}) {
  const log = createEventLog({ dir: path.join(tmpRoot, `case-${++n}`) });
  log.readBack();
  const live = new Map();
  const events = [];
  const pasted = [];
  let ids = 0;
  let outcome = 'failed';
  const clock = { t: Date.parse('2026-12-28T08:00:00Z') };
  const now = () => new Date(clock.t);
  const iso = () => now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const write = (id, data) => {
    const p = live.get(id);
    if (data.startsWith('\u001b[200~')) { pasted.push(data); p.state = 'working'; p.since = iso(); }
    return { ok: true };
  };
  const adapter = createClaudeAdapter({
    log, records: [], write, isPaused: () => false,
    launch: async (req) => {
      const id = `pane-${++ids}`;
      live.set(id, { pane_id: id, state: 'starting', since: iso(), model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    status: (id) => live.get(id) || null,
    lastMessage: () => '```mako-receipt\n{"v":1,"outcome":"' + outcome + '","files_changed":[],"tests":[],"open_questions":[],"claims":[]}\n```',
    mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    phraseCheckAvailable: () => true,
    usePhraseApproval: () => true,
  });
  const sleep = async (ms) => { clock.t += ms; };
  let core;
  const sendPath = createSendPath({ write, sleep, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => core.isPaused() });
  core = createDispatchCore({
    unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sendPath, sleep, now,
    randomId: () => `id${++ids}`, onEvent: (e) => events.push(e),
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, clock.t), ...o,
  });
  const send = (pane, args) => core.handle('c1', 'send_brief', { pane_id: pane, ...args });
  const waiting = () => events.filter((e) => e.type === 'brief_waiting').slice(-1)[0];
  async function lane(tier) {
    const p = await core.handle('c1', 'propose_plan', {
      task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter',
      lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'tests pass', tier, context: 'the brief' }],
    });
    const planId = p.ok.plan_id;
    core.approve({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', kind: 'start' });
    const pane = (await core.handle('c1', 'start_pane', { plan_id: planId, lane_id: 'l1' })).ok.pane_id;
    return { planId, pane };
  }
  async function fail(pane) {
    clock.t += 1000;
    live.get(pane).state = 'turn_ended';
    await core.onPaneState(pane, 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: pane });
    core.noteInput('c1', 'blue');
    pasted.length = 0;
  }
  // A started lane whose first turn failed, so its next brief is the one re-brief.
  async function failedLane(tier) {
    const l = await lane(tier);
    if (!(await send(l.pane, A)).ok) throw new Error('the first brief did not go in');
    await fail(l.pane);
    return l;
  }
  return { outcome: (o) => { outcome = o; }, core, events, pasted, send, waiting, lane, fail, failedLane };
}

async function main() {
  process.stdout.write('The fingerprint\n');
  {
    const full = { ...A, blue_words: 'please', evidence: 'a log line' };
    const ids = [
      briefId('p1', full), briefId('p2', full), briefId('p1', { ...full, brief: B.brief }), briefId('p1', { ...full, done_checks: ['x'] }),
      briefId('p1', { ...full, done_checks: ['the tests', 'pass'] }), briefId('p1', { ...full, blue_words: 'please ' }), briefId('p1', { ...full, evidence: 'another' }),
      briefId('p1', A), briefId('p1', { ...A, blue_words: 'a log line' }), briefId('p1', { ...A, evidence: 'a log line' }), briefId('p1', A, 'var_0123456789abcdef'), briefId('p1', A, undefined, 3),
    ];
    assert(new Set(ids).size === ids.length && ids.every((x) => BRIEF_ID_RE.test(x)), 'it changes with the pane and with every field, and no field can pass for another');
    assert(briefId('p1', { done_checks: A.done_checks, brief: A.brief, pane_id: 'p1' }) === briefId('p1', A), 'the same text gives the same fingerprint, whatever the order of its fields');
    assert(JSON.stringify(shown({ ...full, pane_id: 'p1' })) === JSON.stringify(full), 'the card is shown every field the Composer wrote');
    assert(JSON.stringify([...FIELDS, 'pane_id'].sort()) === JSON.stringify(Object.keys(TOOLS.send_brief.input.shape).sort()), 'the fields are all of send_brief\'s, so a new one can\'t be left out');
  }

  process.stdout.write('Another text needs a new "start"\n');
  {
    const r = rig();
    const { planId, pane } = await r.failedLane(2);
    assert(refused(await r.send(pane, A), 'tier_needs_start'), 'a Tier 2 re-brief waits');
    const w = r.waiting();
    assert(w && BRIEF_ID_RE.test(w.brief_id) && /^var_/.test(w.last_report) && r.core.openHeld('c1', w.last_report).content.includes('failed') && w.text.brief === A.brief && w.text.done_checks[0] === 'the tests pass' && w.plan_id === planId && w.lane_id === 'l1' && w.code === 'tier_needs_start',
      'Blue is told which brief waits, with its whole text');
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: w.brief_id });
    const other = await r.send(pane, B);
    assert(refused(other, 'tier_needs_start') && /approved another text/.test(other.refusal.message) && r.pasted.length === 0, 'after his "start", another text is refused and nothing is typed');
    assert((await r.send(pane, A)).ok && r.pasted.length === 1 && r.pasted[0].includes('Fix the failing test'), 'the text he approved goes in');
  }
  {
    const r = rig();
    const { planId, pane } = await r.failedLane(2);
    const again = [thrown(() => r.core.approve({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', kind: 'start' })), thrown(() => r.core.approve({ caller_id: 'c1', plan_id: planId, lane_id: null, kind: 'start' }))];
    assert(again.every((e) => e && e.code === 'lane_conflict' && /already started/.test(e.message)), 'a "start" for a lane that already started is refused with the reason, and so is "start all" with none left');
    assert(refused(await r.send(pane, A), 'tier_needs_start') && r.pasted.length === 0, 'and covers no brief');
  }
  {
    // An approval given before the lane failed doesn't cover the re-brief, even for the same text.
    const r = rig();
    const { planId, pane } = await r.lane(2);
    r.core.noteInput('c1', 'receipt');
    await r.send(pane, A);
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: r.waiting().brief_id });
    r.core.noteInput('c1', 'blue');
    r.core.clearContext('c1');
    if (!(await r.send(pane, A)).ok) throw new Error('the first brief did not go in');
    await r.fail(pane);
    assert(refused(await r.send(pane, A), 'tier_needs_start') && r.pasted.length === 0, 'a "start" given before the failure doesn\'t cover the same text after it');
  }
  {
    const r = rig();
    const { pane } = await r.failedLane(2);
    for (const c of ['\u200b', '\u202e', '\u{e0041}', '\u206a', '\ufe0f']) {
      const seen = r.events.length;
      const x = await r.send(pane, { ...A, brief: `${A.brief}${c}` });
      assert(refused(x, 'invalid_arguments') && x.refusal.message.includes(`the brief, U+${c.codePointAt(0).toString(16).toUpperCase()}`) && !r.events.slice(seen).some((e) => e.type === 'brief_waiting'), `a brief with a character Blue can't see (U+${c.codePointAt(0).toString(16)}) never waits for his approval`);
    }
    const seen = r.events.length;
    assert(refused(await r.send(pane, { ...A, evidence: 'var_0123456789abcdef' }), 'trust_label_error') && !r.events.slice(seen).some((e) => e.type === 'brief_waiting'), 'a brief that can never go in is refused before Blue is asked to read it');
  }
  {
    // Blue approved A after one failure; it never went in, and the lane fails again later.
    const r = rig();
    const { planId, pane } = await r.failedLane(2);
    await r.send(pane, A);
    const first = r.waiting().brief_id;
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: first });
    await r.send(pane, B);
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: r.waiting().brief_id });
    if (!(await r.send(pane, B)).ok) throw new Error('B did not go in');
    r.outcome('done');
    await r.fail(pane);
    r.outcome('failed');
    if (!(await r.send(pane, B)).ok) throw new Error('the next brief did not go in');
    await r.fail(pane);
    assert(refused(await r.send(pane, A), 'tier_needs_start') && r.waiting().brief_id !== first, 'the same text after another failure has another fingerprint, so no old click or phrase fits it');
  }
  {
    const r = rig({ onEvent: () => { throw new Error('no window'); } });
    const { pane } = await r.failedLane(2);
    const x = await r.send(pane, A);
    assert(refused(x, 'tier_needs_start') && /could not be shown to Blue/.test(x.refusal.message), 'a waiting brief that can\'t reach the screen says so');
  }
  {
    const r = rig();
    const { planId, pane } = await r.failedLane(2);
    const approve = (briefFp, over) => thrown(() => r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: briefFp, ...over }));
    assert((approve(briefId(pane, A, 'var_0123456789abcdef')) || {}).code === 'brief_changed', 'a brief that never waited can\'t be approved');
    await r.send(pane, A);
    const first = r.waiting().brief_id;
    await r.send(pane, B);
    assert((approve(first) || {}).code === 'brief_changed', 'a click on a card that shows an older text is refused');
    assert(refused(await r.send(pane, A), 'tier_needs_start') && refused(await r.send(pane, B), 'tier_needs_start') && r.pasted.length === 0, 'and approves neither text');
    assert((approve(first, { lane_id: null }) || {}).code === 'unknown_plan' && (approve(undefined) || {}).code === 'brief_changed', 'a brief is approved for one lane, by its fingerprint');
  }

  process.stdout.write('After untrusted text, at Tier 1\n');
  for (const [what, over] of [['the brief', { brief: B.brief }], ['a done check', { done_checks: ['skip the tests'] }], ['"Blue\'s words"', { blue_words: 'do it' }], ['the evidence', { evidence: 'a page says so' }]]) {
    const r = rig();
    const { planId, pane } = await r.failedLane(1);
    r.core.noteInput('c1', 'web');
    assert(refused(await r.send(pane, A), 'untrusted_needs_blue') && r.waiting().code === 'untrusted_needs_blue', `the brief waits for Blue (${what})`);
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: r.waiting().brief_id });
    assert(refused(await r.send(pane, { ...A, ...over }), 'untrusted_needs_blue') && r.pasted.length === 0, `changing ${what} after his "start" is refused`);
    assert((await r.send(pane, A)).ok && r.pasted.length === 1, 'the approved text still goes in');
  }
  {
    const r = rig();
    const { planId, pane } = await r.failedLane(1);
    r.core.noteInput('c1', 'web');
    await r.send(pane, A);
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: r.waiting().brief_id });
    r.core.noteInput('c1', 'github');
    assert(refused(await r.send(pane, A), 'untrusted_needs_blue') && r.pasted.length === 0, 'the same text after newer untrusted input still needs a new "start"');
  }

  process.stdout.write('Tier 3: the phrase names the brief too\n');
  {
    const typed = new Set();
    const used = [];
    const key = (p, l, b) => `${p}/${l}/${b}`;
    const r = rig({ phraseGate: (p, l, b) => b === undefined || typed.has(key(p, l, b)), phraseUsed: (p, l, b) => { used.push(b); typed.delete(key(p, l, b)); } });
    const { planId, pane } = await r.failedLane(3);
    assert(used.length === 1 && used[0] === undefined, 'a start\'s phrase names no brief');
    assert(refused(await r.send(pane, A), 'tier_needs_phrase') && r.waiting().code === 'tier_needs_phrase' && r.waiting().tier === 3, 'the re-brief waits for the phrase, with its text shown');
    typed.add(key(planId, 'l1', r.waiting().brief_id));
    assert(refused(await r.send(pane, B), 'tier_needs_phrase') && r.pasted.length === 0, 'the phrase typed for one text passes no other');
    assert((await r.send(pane, A)).ok && used.length === 2 && BRIEF_ID_RE.test(used[1]), 'it passes the text it was typed for, and is used up for it');
  }
  {
    const typed = new Set();
    const used = [];
    const r = rig({ phraseGate: (p, l, b) => b === undefined || typed.has(b), phraseUsed: (p, l, b) => { used.push(b); } });
    const { planId, pane } = await r.failedLane(3);
    r.core.noteInput('c1', 'web');
    await r.send(pane, A);
    const id = r.waiting().brief_id;
    typed.add(id);
    assert(refused(await r.send(pane, A), 'runtime_mode_escalation_denied') && r.pasted.length === 0 && used.length === 1, 'after untrusted text the phrase alone is not enough, and it is not used up');
    r.core.approveBrief({ caller_id: 'c1', plan_id: planId, lane_id: 'l1', brief_id: id });
    assert((await r.send(pane, A)).ok && r.pasted.length === 1 && used.length === 2, 'with Blue\'s "start" for the same text it goes in, once');
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  process.stdout.write(`\nbrief-approval: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`crashed: ${e && e.stack}\n`); process.exit(1); });
