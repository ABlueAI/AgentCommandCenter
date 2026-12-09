'use strict';
// Run: node app/composer/dispatch-watch.test.js
//
// #539 (S78 follow-ups) on the dispatch core (dispatch-server.js) with the real Claude adapter, event
// log, checked send path, receipt store and lane watch, and fake panes, as dispatch-receipts.test.js
// does. Model-free. A held brief goes in when send_brief counts the turn; Pause all undoes its
// excuse when its Esc throws; a turn that starts and ends while a queued brief's send waits for its
// confirmation is seen to have ended; an Esc that lands during a send excuses the new turn; a read
// error that lasts is named in the refusal and told again; a lane failure the log can't record says
// so; the long-run warning only fires while the lane works.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const { createReceiptStore, receiptReader } = require('./receipt-store');
const { createLaneWatch, LONG_RUN_MS, RECEIPT_GRACE_MS, READ_ERROR_RETELL_MS } = require('./lane-watch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-539-'));
let n = 0;

const RECEIPT = (o) => ({ v: 1, outcome: 'done', files_changed: ['app/a.js'], tests: [{ command: 'npm test', result: 'pass' }], open_questions: [], claims: [{ text: 'the tests pass', certainty: 'verified' }], ...o });
const fenced = (obj) => `Done.\n\`\`\`mako-receipt\n${JSON.stringify(obj)}\n\`\`\``;
const ESC = '\u001b';

// o.duringPaste(id, livePane): runs as a brief is pasted. o.escFails: the Esc can't be written.
// o.read: { throws } switches the receipt read to a throwing one. o.logFailsState: the event log
// refuses state records.
function rig(o = {}) {
  const dir = path.join(tmpRoot, `case-${++n}`);
  const receipts = path.join(dir, 'mako-receipts');
  fs.mkdirSync(receipts, { recursive: true });
  const realLog = createEventLog({ dir });
  realLog.readBack();
  const log = o.logFailsState
    ? { ...realLog, append: (e) => (e && e.kind === 'state' && o.logFailsState() ? { ok: false, reason: 'disk full' } : realLog.append(e)) }
    : realLog;
  const live = new Map();
  const writes = [];
  let panes = 0, sids = 0, ids = 0;
  const clock = { t: Date.parse('2026-12-08T08:00:00Z') };
  const now = () => new Date(clock.t);
  const watch = createLaneWatch({ now, formatTime: (d) => d.toISOString().slice(11, 16) });
  const store = createReceiptStore({ fs, fileFor: (id) => path.join(receipts, `${id}.receipt.json`) });
  const reader = receiptReader(store, watch);
  const read = { throws: false };
  const write = (id, data) => {
    writes.push([id, data]);
    const p = live.get(id);
    if (!p) return { ok: false, reason: 'gone' };
    if (data === ESC && o.escFails) return { ok: false, reason: 'the pane did not take the key' };
    if (data.startsWith('\u001b[200~')) { p.state = 'working'; p.since = now().toISOString().replace(/\.\d{3}Z$/, 'Z'); }
    if (data.startsWith('\u001b[200~') && o.duringPaste) o.duringPaste(id, p);
    return { ok: true };
  };
  const adapter = createClaudeAdapter({
    log: realLog,
    records: [],
    launch: async (req) => {
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-08T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write,
    status: (id) => live.get(id) || null,
    readReceipt: (id) => { if (read.throws) throw new Error('EACCES: permission denied'); return reader(id); },
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    isPaused: () => false,
  });
  const events = [];
  let core;
  const sendPath = createSendPath({
    write, sleep: async () => {}, log: realLog, confirmMs: 500, pollMs: 250,
    onNotDelivered: (i) => events.push({ type: 'not_delivered', ...i }), isPaused: () => core.isPaused(),
  });
  core = createDispatchCore({
    log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sendPath,
    sleep: async (ms) => { clock.t += ms; }, now, randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter', watch,
  });
  const receiptFile = (id) => path.join(receipts, `${id}.receipt.json`);
  const writeReceipt = (id, message) => fs.writeFileSync(receiptFile(id), JSON.stringify(message === null
    ? { v: 1, at: now().toISOString(), state: 'missing' }
    : { v: 1, at: now().toISOString(), state: 'text', message }));
  const endTurn = (id, message) => {
    if (message !== undefined) writeReceipt(id, message);
    live.get(id).state = 'turn_ended';
    live.get(id).since = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return core.onPaneState(id, 'turn_ended');
  };
  return { core, live, writes, events, endTurn, writeReceipt, clock, watch, now, read, receiptFile };
}

const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (lanes) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const refused = (r, code) => r && r.refusal && r.refusal.code === code;
const pastes = (writes) => writes.filter(([, d]) => d.startsWith('\u001b[200~')).length;

async function started(r, lanes) {
  const p = await r.core.handle('c1', 'propose_plan', PLAN(lanes));
  const s = await r.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: lanes[0].lane_id });
  if (!s.ok) throw new Error(`start refused: ${JSON.stringify(s.refusal)}`);
  return { plan_id: p.ok.plan_id, pane_id: s.ok.pane_id };
}

async function main() {
  process.stdout.write('A held brief goes in when send_brief counts the turn\n');
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    const q = await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF }); // queued while it works
    const pasted = pastes(r.writes);
    r.clock.t += 1000;
    await r.endTurn(pane); // held: the receipt may still land
    assert(q.ok.delivery === 'queued_waiting_on_you' && pastes(r.writes) === pasted, 'the queued brief is held while the ended turn\'s receipt may still land');
    r.writeReceipt(pane, fenced(RECEIPT()));
    const third = await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF }); // counts the turn first
    assert(pastes(r.writes) === pasted + 1, 'send_brief counts the turn, and the held brief goes in first, in order');
    assert(third.ok && third.ok.delivery === 'queued_waiting_on_you', 'the new brief is queued behind it, not typed over it');
  }

  process.stdout.write('Pause all undoes its excuse when its Esc throws\n');
  {
    const r = rig({ escFails: true });
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    await r.core.onPaneState(pane, 'working');
    const problem = await r.core.pauseAll('button');
    assert(typeof problem === 'string' && /Esc not sent to pane-1/.test(problem), 'Pause all names the pane its Esc could not reach');
    await r.core.resumeAll();
    r.clock.t += 1000;
    await r.endTurn(pane, fenced(RECEIPT({ outcome: 'failed' })));
    await r.core.handle('c1', 'read_receipt', { pane_id: pane });
    assert(r.events.some((e) => e.type === 'rebrief_allowed' && e.pane_id === pane), 'no Esc went in, so the turn ran on and its failure still counts');
  }
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    await r.core.onPaneState(pane, 'working');
    await r.core.pauseAll('button');
    r.clock.t += 1000;
    await r.endTurn(pane, fenced(RECEIPT({ outcome: 'failed' })));
    await r.core.handle('c1', 'read_receipt', { pane_id: pane });
    assert(!r.events.some((e) => e.type === 'rebrief_allowed'), 'while an Esc that went in excuses the turn (the control case)');
  }

  process.stdout.write('A queued brief\'s send: the state events during it are replayed\n');
  {
    let core = null;
    let fast = false;
    const r = rig({ duringPaste: (id, p) => {
      if (!fast) return;
      // The worker starts and finishes between the confirmation polls of the queued brief's send.
      p.state = 'turn_ended'; p.since = '2026-12-08T09:00:00Z';
      core.onPaneState(id, 'working'); core.onPaneState(id, 'turn_ended');
    } });
    core = r.core;
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF }); // queued
    r.clock.t += 1000;
    r.writeReceipt(pane, fenced(RECEIPT())); // the first turn's done receipt lands
    r.clock.t += 1000;
    fast = true;
    const d = await r.endTurn(pane); // the done turn is counted; the queued brief goes in
    assert(d && d.delivery === 'delivered', 'the queued brief is delivered');
    assert(r.watch.unsettled(pane), 'the turn it started, which ended while its send was confirmed, is seen to have ended');
    r.clock.t += RECEIPT_GRACE_MS;
    const sigs = await r.core.tickWatch();
    assert(sigs.some((x) => x.type === 'receipt_not_received') && sigs.some((x) => x.type === 'rebrief_allowed'), 'and its missing receipt is counted');
  }

  process.stdout.write('An Esc during a send excuses the new turn\n');
  {
    let core = null;
    let paneId = null;
    let arm = false;
    const r = rig({ duringPaste: () => {
      if (!arm) return;
      arm = false;
      // Blue's Esc lands while the brief's send waits for its confirmation.
      core.handle('c1', 'interrupt', { pane_id: paneId });
    } });
    core = r.core;
    const { pane_id: pane } = await started(r, [LANE()]);
    paneId = pane;
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    r.clock.t += 1000;
    await r.endTurn(pane, fenced(RECEIPT()));
    r.clock.t += 1000;
    arm = true;
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    r.clock.t += 1000;
    await r.endTurn(pane, null); // the Esc cut the turn short: no receipt
    r.clock.t += RECEIPT_GRACE_MS;
    await r.core.tickWatch();
    assert(!r.events.some((e) => e.type === 'rebrief_allowed' || e.type === 'no_receipt'), 'a turn an Esc ended mid-send is not a failure');
  }

  process.stdout.write('A read error that lasts\n');
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    r.clock.t += 1000;
    await r.endTurn(pane);
    r.read.throws = true;
    r.clock.t += RECEIPT_GRACE_MS;
    let sigs = await r.core.tickWatch();
    assert(sigs.filter((x) => x.type === 'receipt_unreadable').length === 1 && !sigs.some((x) => x.type === 'rebrief_allowed'), 'tickWatch: a receipt read that throws is told and not charged to the worker');
    const b = await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    assert(refused(b, 'receipt_pending') && /can't be read/.test(b.refusal.message) && /EACCES/.test(b.refusal.message) && !/moments ago/.test(b.refusal.message),
      'the refusal names the read error, not "moments ago"');
    r.clock.t += 60 * 1000;
    sigs = await r.core.tickWatch();
    assert(!sigs.some((x) => x.type === 'receipt_unreadable'), 'not told again within the retell time');
    r.clock.t += READ_ERROR_RETELL_MS;
    sigs = await r.core.tickWatch();
    assert(sigs.some((x) => x.type === 'receipt_unreadable' && x.again === true), 'told again once it has lasted the retell time');
    r.read.throws = false;
    r.writeReceipt(pane, fenced(RECEIPT()));
    const ok = await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    assert(ok.ok && ok.ok.delivery === 'delivered', 'once the receipt can be read the turn is counted and the brief goes in');
  }
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    r.clock.t += 1000;
    await r.endTurn(pane);
    const b = await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    assert(refused(b, 'receipt_pending') && /moments ago/.test(b.refusal.message), 'a receipt still landing keeps the "moments ago" refusal');
  }
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    r.clock.t += 1000;
    fs.rmSync(path.dirname(r.receiptFile(pane)), { recursive: true, force: true }); // the hook had nowhere to write
    await r.endTurn(pane);
    r.clock.t += RECEIPT_GRACE_MS;
    const sigs = await r.core.tickWatch();
    assert(sigs.some((x) => x.type === 'receipt_unreadable' && /receipts folder is missing/.test(x.reason)) && !sigs.some((x) => x.type === 'receipt_not_received' || x.type === 'rebrief_allowed'),
      'a missing receipts folder is named as such, not as the worker\'s "receipt not received"');
  }

  process.stdout.write('A lane failure the event log can\'t record\n');
  {
    let failState = false;
    const r = rig({ logFailsState: () => failState });
    const { pane_id: pane } = await started(r, [LANE()]);
    for (let i = 0; i < 2; i++) {
      await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
      r.clock.t += 1000;
      if (i === 1) failState = true;
      await r.endTurn(pane, fenced(RECEIPT({ outcome: 'failed' })));
      await r.core.handle('c1', 'read_receipt', { pane_id: pane });
    }
    const lf = r.events.find((e) => e.type === 'lane_failed');
    assert(lf && Array.isArray(lf.problems) && /lane failure not recorded: disk full/.test(lf.problems[0]), 'Blue still sees the red node, with "lane failure not recorded" and why');
  }

  process.stdout.write('The long-run warning only while the lane works\n');
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    for (let i = 0; i < 2; i++) {
      await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
      r.clock.t += 1000;
      await r.endTurn(pane, fenced(RECEIPT({ outcome: 'failed' })));
      await r.core.handle('c1', 'read_receipt', { pane_id: pane });
    }
    r.clock.t += LONG_RUN_MS * 2;
    const sigs = await r.core.tickWatch();
    assert(r.events.some((e) => e.type === 'lane_failed') && !sigs.some((x) => x.type === 'long_run'), 'a lane that failed twice and sits idle gets no long-run warning');
  }
  {
    const r = rig();
    const { pane_id: pane } = await started(r, [LANE()]);
    await r.core.handle('c1', 'send_brief', { pane_id: pane, ...BRIEF });
    await r.core.onPaneState(pane, 'working');
    r.live.get(pane).state = 'gone';
    await r.core.onPaneState(pane, 'gone');
    r.clock.t += LONG_RUN_MS;
    assert(!(await r.core.tickWatch()).some((x) => x.type === 'long_run'), 'nor does a lane whose pane is gone');
  }
}

main().then(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* temp */ }
  process.stdout.write(`\ncomposer-dispatch-watch: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => { process.stderr.write(`crashed: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
