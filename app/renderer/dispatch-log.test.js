'use strict';
// Run: node app/renderer/dispatch-log.test.js
// S82: the control room's dispatch log (V5) from a fixture event log: who started what, when, with
// which model, and why; newest first; a resume is its own row; the lane's current state follows its
// own pane only; records it can't read are counted, never dropped silently; text only in the DOM.
// The fixture is checked against the real record schema, so it can't drift from S76's format.

const L = require('./dispatch-log');
const { schemas } = require('../composer/contracts');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

let seq = 0;
const at = (m) => `2026-12-09T09:${String(m).padStart(2, '0')}:00.000Z`;
const rec = (m, r) => ({ v: 1, seq: (seq += 1), at: at(m), ...r });
const intent = (m, action, lane, extra) => rec(m, { kind: 'intent', action, task_id: 'video', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, ...extra });
const PAD = `\n${'Context for the worker, kept short in the list but long enough for the brief schema. '.repeat(3)}`;
const BRIEF_A = `# Add SRT captions to Video Scout\nFiles: app/video-scout.js\nDone when: tests pass${PAD}`;
const FIXTURE = [
  intent(1, 'start', 'lane-a', { brief: BRIEF_A, repo: 'AgentCommandCenter', role: 'builder' }),
  rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-a', pane_id: 'pane-1', to: 'working' }),
  intent(3, 'start', 'lane-b', { tier: 2, model: 'sonnet-5.5', effort: 'medium', brief: `Review the captions PR for missing tests and report back${PAD}` }),
  rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-b', pane_id: 'pane-2', to: 'needs_you' }),
  intent(5, 'send', 'lane-a', { pane_id: 'pane-1', brief: `Also cover the empty transcript case please${PAD}` }),
  rec(6, { kind: 'state', pane_id: 'pane-1', to: 'gone' }),
  intent(7, 'resume', 'lane-a', { pane_id: 'pane-1', tier: 3 }),
  rec(8, { kind: 'state', pane_id: 'pane-1', to: 'turn_ended' }), // the old pane's late report
  rec(9, { kind: 'state', task_id: 'video', lane_id: 'lane-a', pane_id: 'pane-3', to: 'working' }),
  rec(10, { kind: 'message', from: 'blue', text: 'how is it going?' }),
];

process.stdout.write('dispatch-log: the fixture is S76 records\n');
for (const r of FIXTURE) {
  const p = schemas.EventRecord.safeParse(r);
  assert(p.success, `record ${r.seq} (${r.kind}) fits the event record schema`);
}

process.stdout.write('dispatch-log: who started what, when, with which model, and why\n');
const log = L.buildDispatchLog(FIXTURE);
eq(log.rows.map((r) => [r.action, r.lane, r.at]), [['resume', 'lane-a', at(7)], ['start', 'lane-b', at(3)], ['start', 'lane-a', at(1)]], 'starts and resumes only, newest first');
eq([log.rows[2].model, log.rows[2].effort, log.rows[2].provider], ['opus-5.5', 'high', 'claude'], 'the model and effort');
eq(log.rows[2].why, 'Add SRT captions to Video Scout', "why: the brief's first line, heading mark removed");
eq(log.rows[1].why, 'Review the captions PR for missing tests and report back', 'a one-line brief');
eq(log.rows[0].why, 'no brief recorded', 'a resume with no brief says so');
eq(log.rows.map((r) => r.who), ['Blue\'s safe phrase (Tier 3)', 'Blue said "start" (Tier 2)', 'Mako (Tier 1, by itself)'], 'who: from the tier');
eq([log.rows[2].role, log.rows[2].repo], ['builder', 'AgentCommandCenter'], 'role and repo');
eq(log.rows.map((r) => r.now), ['working', 'needs you', 'pane gone'], "each row's latest state from its own pane; the old pane's late report doesn't move the resumed row");
eq(log.skipped, 0, 'nothing skipped');

process.stdout.write('dispatch-log: a Claude lane\'s why comes from its first brief (worker C item 6 (3))\n');
{
  // A Claude start carries no brief (adapters.js start): its words go in with the lane's first send.
  const recs = [
    intent(1, 'start', 'lane-c', {}),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-c', pane_id: 'pane-7', to: 'starting' }),
    intent(3, 'send', 'lane-c', { pane_id: 'pane-7', brief: `# Fix the empty transcript case\nFiles: app/a.js${PAD}` }),
    intent(4, 'send', 'lane-c', { pane_id: 'pane-7', brief: `A second brief, not the lane's reason${PAD}` }),
    intent(5, 'start', 'lane-d', {}),
    intent(6, 'send', 'lane-d', { pane_id: 'pane-8' }), // a send whose brief didn't fit the record schema
  ];
  for (const r of recs) assert(schemas.EventRecord.safeParse(r).success, `record ${r.seq} fits the event record schema`);
  const lg = L.buildDispatchLog(recs);
  const c = lg.rows.find((r) => r.lane === 'lane-c');
  const dd = lg.rows.find((r) => r.lane === 'lane-d');
  eq(c.why, 'Fix the empty transcript case', 'a start with no brief takes the first line of the lane\'s first send');
  eq(dd.why, 'no brief recorded', 'a send with no brief words leaves "no brief recorded"');
  const lg2 = L.buildDispatchLog([intent(1, 'start', 'lane-e', { brief: BRIEF_A }), intent(2, 'send', 'lane-e', { pane_id: 'pane-9', brief: `Something else${PAD}` })]);
  eq(lg2.rows[0].why, 'Add SRT captions to Video Scout', 'a start that carries its brief keeps it');
  // A send from another pane is not this lane's reason.
  const lg3 = L.buildDispatchLog([
    intent(1, 'start', 'lane-f', {}),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-f', pane_id: 'pane-7', to: 'starting' }),
    intent(3, 'send', 'lane-f', { pane_id: 'pane-9', brief: `Another pane's words${PAD}` }),
  ]);
  eq(lg3.rows[0].why, 'no brief recorded', 'a send from a pane other than the lane\'s current one doesn\'t fill its why');
  // A resume with no brief takes the next send's words; the start row keeps its own.
  const lg4 = L.buildDispatchLog([
    intent(1, 'start', 'lane-g', { brief: BRIEF_A }),
    intent(2, 'resume', 'lane-g', { pane_id: 'pane-1' }),
    rec(3, { kind: 'state', task_id: 'video', lane_id: 'lane-g', pane_id: 'pane-2', to: 'starting' }),
    intent(4, 'send', 'lane-g', { pane_id: 'pane-2', brief: `Pick up where the last pane stopped${PAD}` }),
  ]);
  eq(lg4.rows.map((r) => [r.action, r.why]), [['resume', 'Pick up where the last pane stopped'], ['start', 'Add SRT captions to Video Scout']], 'a resume with no brief takes the next send\'s words; the start row keeps its own');
}

process.stdout.write('dispatch-log: the time is shown in local time (worker C item 6 (3))\n');
{
  const d = new Date('2026-12-09T09:05:00.000Z');
  const p2 = (n) => String(n).padStart(2, '0');
  const local = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  eq(L.localTime('2026-12-09T09:05:00.000Z'), local, 'an ISO time is shown in the PC\'s local time');
  eq(L.localTime('not a time'), 'not a time', 'a time that can\'t be read is shown as it came');
  assert(!/UTC/.test(L.localTime('2026-12-09T09:05:00Z')), 'no "UTC" on a local time');
}

process.stdout.write('dispatch-log: a resumed lane never binds back to the pane it left\n');
{
  // The resume names its old pane whenever this run started it (adapters.js); one that names none
  // left a pane from an earlier run, which can't report now, and is covered by the reused-id case below.
  for (const resumeExtra of [{ pane_id: 'old-p' }]) {
    const recs = [
      intent(1, 'start', 'lane-r'),
      rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'old-p', to: 'working' }),
      intent(3, 'resume', 'lane-r', resumeExtra),
      rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'old-p', to: 'gone' }), // lane-qualified, late
      rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'new-p', to: 'working' }),
    ];
    const l = L.buildDispatchLog(recs);
    eq(l.rows.map((r) => [r.action, r.now]), [['resume', 'working'], ['start', 'working']],
      'start, old pane working, resume naming the old pane, old pane gone, new pane working: the resumed row shows the new pane\'s state');
  }  // After a Mako restart pane ids start again at pty0: the resume names no pane (adapters.js), and
  // its new pane gets the old id back. Its "starting" binds it, and the row follows it.
  const reused = L.buildDispatchLog([
    intent(1, 'start', 'lane-q'),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'starting' }),
    rec(3, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'working' }),
    intent(4, 'resume', 'lane-q'),
    rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'starting' }),
    rec(6, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'working' }),
  ]);
  eq(reused.rows.map((r) => [r.action, r.now]), [['resume', 'working'], ['start', 'working']], 'a resume after a restart whose new pane reuses the old id: the resumed row shows working');
  // Even a named old pane id handed out again binds through its new "starting" record.
  const namedReused = L.buildDispatchLog([
    intent(1, 'start', 'lane-n'),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'working' }),
    intent(3, 'resume', 'lane-n', { pane_id: 'pty1' }),
    rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'starting' }),
    rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'needs_you' }),
  ]);
  eq(namedReused.rows[0].now, 'needs you', 'a new pane that reuses the named old id binds through "starting"');
}

process.stdout.write('dispatch-log: limits and bad records\n');
{
  const bad = L.buildDispatchLog([null, 7, { kind: 'intent', action: 'start' }, { kind: 'state', to: 'working' }, ...FIXTURE.slice(0, 2)]);
  eq([bad.rows.length, bad.skipped], [1, 4], 'records it can not read are counted');
  eq(L.buildDispatchLog('nope'), { rows: [], skipped: 0, more: 0 }, 'not a list: nothing, no throw');
  const many = [];
  for (let i = 0; i < L.MAX_ROWS + 5; i += 1) many.push({ v: 1, seq: i + 1, at: at(1), kind: 'intent', action: 'start', task_id: 't', lane_id: `l${i}`, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1 });
  const capped = L.buildDispatchLog(many);
  eq([capped.rows.length, capped.more, capped.rows[0].lane], [L.MAX_ROWS, 5, `l${L.MAX_ROWS + 4}`], 'at most MAX_ROWS rows, the newest kept, the rest counted');
  eq(L.firstLine(`${'x'.repeat(300)}\nmore`).length, 160, 'a long first line is cut');
  eq(L.firstLine('\n\n  \nreal line'), 'real line', 'blank lines before the first are skipped');
}

process.stdout.write('dispatch-log: the list is text only\n');
{
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.className = ''; this._text = ''; }
    appendChild(c) { this.children.push(c); return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  }
  const doc = { createElement: (t) => new Node(t), createDocumentFragment: () => new Node('#frag') };
  const evil = L.buildDispatchLog([intent(1, 'start', 'lane-x', { brief: '<img src=x onerror=alert(1)>' })]);
  const frag = L.renderRows(doc, evil);
  const li = frag.children[0];
  eq(li.tag, 'li', 'one row');
  assert(li.textContent.includes('Why: <img src=x onerror=alert(1)>'), 'markup in a brief is shown as text');
  assert(!Object.prototype.hasOwnProperty.call(li, 'innerHTML'), 'no innerHTML is ever set');
  eq(li.attrs['data-lane'], 'lane-x', 'the row names its lane');
  const when = li.children.find((c) => c.className === 'mk-dispatch-when');
  assert(when && when.textContent === L.localTime(evil.rows[0].at) && !/UTC/.test(when.textContent), `worker C item 6 (3): the row's time is drawn in local time (got ${when && when.textContent})`);
  const empty = L.renderRows(doc, { rows: [], skipped: 2, more: 0 });
  eq(empty.children.map((c) => c.textContent), ['Nothing started yet.', "2 log records couldn't be read for this list."], 'an empty list says so, and names unread records');
  const fromRead = L.renderRows(doc, { rows: [], skipped: 0, more: 0 }, { ok: true, unreadable: 3, truncated: true });
  eq(fromRead.children.map((c) => c.textContent), [
    'Nothing started yet.',
    "3 event-log lines couldn't be parsed; a start on them is not listed.",
    'The event log is longer than one read: starts older than the read are not listed.',
  ], "the event-log read's unparsed lines and cut-off start are said, never dropped");
  eq(L.renderRows(doc, { rows: [], skipped: 0, more: 0 }, { ok: true, unreadable: 0, truncated: false }).children.length, 1, 'a clean read adds nothing');
}

process.stdout.write(`\ndispatch-log: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
