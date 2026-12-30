'use strict';
// Run: node app/composer/waiting-briefs.test.js
//
// S80 part 3: the briefs that wait for Blue's "start", as his card reads them: the real composer-app.js,
// dispatch core, Claude adapter, event log and send path, with stand-in panes. Model-free. The card is in
// renderer/brain-brief-cards.test.js, and in the real window in brain-app-integration.test.js.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createComposerApp } = require('./composer-app');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { createWaitingBriefs } = require('./waiting-briefs');
const buildMode = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s80-waiting-'));
let cases = 0;
const LONG = 'a'.repeat(200);
const A = { brief: `Fix the failing test. ${LONG}`, done_checks: ['the tests pass', 'nothing else changed'] };
const B = { brief: `Fix it another way. ${LONG}`, done_checks: ['the tests pass'] };

async function rig(o = {}) {
  const dir = path.join(tmp, `case-${++cases}`);
  const log = createEventLog({ dir });
  const live = new Map();
  const logs = [], events = [], pasted = [];
  let ids = 0;
  const clock = { t: Date.parse('2026-12-28T08:00:00Z') };
  const iso = () => new Date(clock.t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const app = createComposerApp({
    net, platform: process.platform === 'win32' ? 'win32' : 'linux', socketDir: dir,
    log: (l) => logs.push(l),
    makeGuard: () => createLlmGuard({ masker: createSecretMasker(), detector: { status: () => ({ state: 'ready', reason: null }), async reload() {}, async load() {},
      async classify(inputs) { return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })); } } }),
    getEventLog: () => ({ log, records: log.readBack().records }),
    getSafePhrase: () => null,
    paneCalls: {
      write: (id, data) => { const p = live.get(id); if (data.startsWith('\u001b[200~')) { pasted.push(data); p.state = 'working'; p.since = iso(); } return { ok: true }; },
      status: (id) => live.get(id) || null,
      lastMessage: () => '```mako-receipt\n{"v":1,"outcome":"failed","files_changed":[],"tests":[],"open_questions":["is it <b>so</b>?"],"claims":[]}\n```',
    },
    launch: async (req) => {
      const id = `pane-${++ids}`;
      live.set(id, { pane_id: id, state: 'starting', since: iso(), model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    fencedRoles: new Set(), repos: () => ['AgentCommandCenter'],
    buildMode: () => buildMode.effectiveMode({ mode: 'steady' }, new Date(clock.t)),
    sleep: async (ms) => { clock.t += ms; }, now: () => new Date(clock.t),
    notify: () => {}, onNotDelivered: () => {},
    onEvent: (e) => events.push(e),
    ...o,
  });
  const before = app.waitingBriefs();
  const s = await app.start();
  if (!s.ok) throw new Error(`the Composer did not start: ${JSON.stringify(s)}`);
  const core = app.core();
  const send = (pane, args) => core.handle('c1', 'send_brief', { pane_id: pane, ...args });
  // A Tier 2 worker whose first turn failed: its next brief waits for Blue.
  async function failedLane(id = 'l1') {
    const p = await core.handle('c1', 'propose_plan', { task_id: 'login-page', title: 'A task', repo: 'AgentCommandCenter',
      lanes: [{ lane_id: id, does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: [`app/${id}.js`], check: 'tests pass', tier: 2, context: 'the brief' }] });
    const plan = p.ok.plan_id;
    app.approve({ caller_id: 'c1', plan_id: plan, lane_id: id, kind: 'start' });
    const pane = (await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: id })).ok.pane_id;
    const first = await send(pane, A);
    if (!first.ok) throw new Error(`the first brief did not go in: ${JSON.stringify(first)}`);
    clock.t += 1000;
    live.get(pane).state = 'turn_ended';
    await app.onPaneState(pane, 'turn_ended');
    await core.handle('c1', 'read_receipt', { pane_id: pane });
    core.noteInput('c1', 'blue');
    pasted.length = 0;
    return { plan, pane };
  }
  const start = (b) => app.approve({ caller_id: b.caller_id, plan_id: b.plan_id, lane_id: b.lane_id, kind: 'start', brief_id: b.brief_id });
  return { app, core, logs, events, pasted, live, send, failedLane, before, start, briefs: () => app.waitingBriefs().briefs };
}
const code = (r) => r && r.refusal && r.refusal.code;

async function main() {
  process.stdout.write('What the card reads\n');
  {
    const r = await rig();
    assert(JSON.stringify(r.before) === '{"ok":true,"briefs":[]}', 'before the Composer starts nothing waits');
    const { plan, pane } = await r.failedLane();
    assert(r.briefs().length === 0, 'a worker that failed and has no new brief shows nothing');
    assert(code(await r.send(pane, A)) === 'tier_needs_start', 'its retry waits for Blue');
    const [b] = r.briefs();
    assert(b.lane_id === 'l1' && b.plan_id === plan && b.task_id === 'login-page' && b.tier === 2 && b.code === 'tier_needs_start' && b.approved === false, 'the card gets who it is for and why it waits');
    assert(b.text.brief === A.brief && b.text.done_checks.length === 2, 'with every word the Composer wrote');
    assert(b.attached.length === 1 && b.attached[0].what === 'report' && b.attached[0].text.includes('<b>so</b>'), 'and the worker\'s own report that goes in with it, opened');
    b.text.brief = 'changed';
    assert(r.briefs()[0].text.brief === A.brief, 'what the card does with its copy changes nothing here');
    const click = r.start(b);
    assert(click.ok === true && r.briefs()[0].approved === true && r.pasted.length === 0, 'his click approves it; the card says so, and nothing is typed yet');
    assert((await r.send(pane, A)).ok && r.pasted.length === 1 && r.pasted[0].includes('Fix the failing test'), 'the same text then goes in');
    assert(r.briefs().length === 0, 'and the card has nothing left to show');
    assert(!r.logs.some((l) => l.includes('failing test') || l.includes('<b>')), 'no word of it is in Logs');
    assert(r.events.some((e) => e.type === 'brief_waiting') && r.events.some((e) => e.type === 'approved'), 'main still hears every event');
    await r.app.stop();
  }
  process.stdout.write('When the text or the worker changes\n');
  {
    const r = await rig();
    const { pane } = await r.failedLane();
    await r.send(pane, A);
    const [first] = r.briefs();
    await r.send(pane, B);
    const now = r.briefs();
    assert(now.length === 1 && now[0].text.brief === B.brief && now[0].brief_id !== first.brief_id, 'another text takes the first one\'s place');
    assert(r.start(first).code === 'brief_changed' && r.briefs()[0].approved === false, 'a click on the old card is refused, and approves nothing');
    r.start(now[0]);
    const asked = r.briefs()[0].asked;
    await r.send(pane, A);
    assert(r.briefs()[0].approved === false && r.briefs()[0].asked > asked && r.briefs()[0].text.brief === A.brief, 'a changed text after his click asks again');
    r.live.get(pane).state = 'gone';
    assert(r.briefs().length === 0, 'a worker that ended has no brief to approve');
    r.live.get(pane).state = 'turn_ended';
    await r.send(pane, A);
    assert(r.briefs().length === 1, 'asked again, it is back');
    await r.core.onWorkerWrite(pane, 'other/file.js');
    assert(r.briefs().length === 0, 'and a worker stopped for writing outside its files has none');
    await r.app.stop();
  }
  process.stdout.write('What can\'t be shown\n');
  {
    const r = await rig();
    const { pane } = await r.failedLane();
    await r.send(pane, A);
    r.core.openHeld = () => { throw Object.assign(new Error('secret words'), { code: 'unknown_variable' }); };
    const [b] = r.briefs();
    r.briefs();
    assert(b.attached[0].unreadable === true && !('text' in b.attached[0]), 'held words that can\'t be opened are named as such');
    const said = r.logs.filter((l) => l.includes('could not be opened'));
    assert(said.length === 1 && said[0].includes('unknown_variable') && !said[0].includes('secret words'), 'Logs say so once, by its code');
    r.core.snapshot = () => { throw new Error('x'); };
    assert(r.app.waitingBriefs().ok === false, 'a read that fails is a refusal, never "nothing waits"');
    await r.app.stop();
  }
  {
    const lines = [];
    const w = createWaitingBriefs({ waits: () => true, paneOf: () => ({ task_id: null, gone: false }), openHeld: () => ({ content: 'a\u202eb\u200bc\nd', source: 'web_page' }), log: (l) => lines.push(l) });
    const ev = { type: 'brief_waiting', caller_id: 'c1', pane_id: 'p1', plan_id: 'plan-1', lane_id: 'l1', tier: 1, code: 'untrusted_needs_blue', brief_id: 'f'.repeat(64), text: A, stored: ['var_0123456789abcdef'], last_report: null };
    let threw = false;
    try { w.note({ ...ev, text: undefined }); } catch { threw = true; }
    assert(threw, 'a waiting brief with no text throws, so the core says it could not be shown');
    w.note(ev);
    assert(w.read().briefs[0].attached[0].text === 'a[U+202E]b[U+200B]c\nd', 'characters he can\'t see in outside text are written out');
    w.note({ type: 'approved', plan_id: 'plan-1', lanes: ['l1'], kind: 'start' });
    assert(w.read().briefs[0].approved === false, 'a "start" for the worker is no approval of the text');
  }
  {
    // The core believes a brief was shown only when it was kept for the card.
    const r = await rig({ onEvent: () => { throw new Error('the window is gone'); } });
    const { pane } = await r.failedLane();
    const res = await r.send(pane, A);
    assert(code(res) === 'tier_needs_start' && /could not be shown to Blue/.test(res.refusal.message), 'when main can\'t be told, the Composer hears that Blue was not shown it');
    await r.app.stop();
  }
  process.stdout.write('The wiring\n');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert(/\r?\nhandleTrustedIpc\('composer-briefs-read', \(\) => composerApp\.waitingBriefs\(\)\);\r?\n/.test(src('main.js')), 'main.js: its own fixed, sender-checked call with no argument');
  assert(/composerBriefsRead: \(\) => ipcRenderer\.invoke\('composer-briefs-read'\),/.test(src('preload.js')), 'preload.js sends nothing with it');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nwaiting-briefs: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
