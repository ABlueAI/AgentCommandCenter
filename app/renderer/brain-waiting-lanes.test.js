'use strict';
// Run: node app/renderer/brain-waiting-lanes.test.js
//
// S80, V14 item 5: the card of the workers that wait for others, on a small stand-in DOM, fed by the real
// lane-after.js. In the real window: brain-app-integration.test.js. From the real Composer:
// composer/lane-after-wiring.test.js.

const fs = require('fs');
const path = require('path');
const { readWaiting, createWaitingCard, start } = require('./brain-waiting-lanes');
const { createLaneAfter } = require('../composer/lane-after');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
class Node {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.own = ''; this.parentNode = null; this.on = {}; }
  set textContent(t) { this.own = String(t); this.kids = []; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(' '); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { this.kids.push(n); n.parentNode = this; return n; }
  insertBefore(n, ref) { this.kids.splice(this.kids.indexOf(ref), 0, n); n.parentNode = this; }
  replaceChildren() { this.kids = []; }
  addEventListener(t, fn) { this.on[t] = fn; }
  find(k, v) { for (const c of this.kids) { if (c.attrs[k] === v) return c; const f = c.find(k, v); if (f) return f; } return null; }
}
const doc = { createElement: (t) => new Node(t) };
const NOTE = 'It starts without the work of build: that work is not in its folder yet.';
const L = (o) => ({ caller_id: 'mako-1', plan_id: 'plan-1', lane_id: 'tests', task_id: 'login-page', state: 'waiting', reason: 'build has not finished', note: NOTE, ...o });
const settle = () => new Promise((r) => setImmediate(r));

async function main() {
  process.stdout.write('What it says\n');
  {
    const host = new Node('div');
    const card = createWaitingCard(doc, host);
    const show = (x) => card.show(readWaiting(x));
    show([]);
    assert(host.textContent === '', 'nobody waits: nothing is drawn');
    show([L()]);
    assert(/tests \(on login-page\) waits: build has not finished\. /.test(host.textContent) && host.textContent.includes(NOTE), 'who waits, for what, and that it gets no work of the other yet');
    assert(host.kids[0].className === 'mk-card' && !host.find('data-action', 'hideWaiting'), 'a worker that only waits is no alarm and has no button');
    const el = host.kids[0];
    show([L()]);
    assert(host.kids[0] === el, 'the same answer redraws nothing');
    show([L({ state: 'not_started', reason: 'not started: build failed' })]);
    assert(/tests \(on login-page\) can't start yet: build failed\. /.test(host.textContent), 'why it can\'t start, without saying "not started" twice');
    show([L({ state: 'needs_you', reason: 'not started: tests is Tier 2 and waits for "start".' })]);
    assert(/needs you: tests is Tier 2 and waits for "start"\. /.test(host.textContent) && host.kids[0].className.includes('mk-card-alert'), 'one that needs him is marked, with one full stop');
    show([L({ state: 'paused', reason: 'Pause all is on' })]);
    assert(/is paused: Pause all is on\./.test(host.textContent), 'Pause all is named');
    show([]);
    assert(host.textContent === '', 'once none waits, the card leaves');
  }
  process.stdout.write('Hide\n');
  {
    const host = new Node('div');
    const card = createWaitingCard(doc, host);
    const stuck = L({ state: 'not_started', reason: 'not started: build failed' });
    const show = (x) => card.show(readWaiting(x));
    show([stuck, L({ plan_id: 'plan-2' })]);
    host.find('data-action', 'hideWaiting').on.click();
    assert(!/build failed/.test(host.textContent) && /waits/.test(host.textContent), 'it takes away that line at once, and not the same name in another plan');
    show([stuck]);
    assert(host.textContent === '', 'and it stays away');
    show([L({ state: 'not_started', reason: 'not started: build is held for you' })]);
    assert(/held for you/.test(host.textContent), 'until something about it changes');
    show([stuck]);
    assert(/build failed/.test(host.textContent), 'and what was hidden before is then shown again too');
  }
  process.stdout.write('What can\'t be read is said\n');
  {
    const host = new Node('div');
    const card = createWaitingCard(doc, host);
    card.show(readWaiting([L(), L({ lane_id: 'BAD ID' }), L({ lane_id: 'x', state: 'new-state' }), null]));
    assert(/tests/.test(host.textContent) && /3 waiting workers couldn't be read/.test(host.textContent), 'one that can\'t be read is counted, and hides no other');
    card.show(readWaiting({ nope: 1 }));
    assert(/tests/.test(host.textContent) && /can't read which workers wait \(waiting-malformed\)/.test(host.textContent), 'a failed read is said and keeps the card');
    card.show(readWaiting([L()]));
    assert(!/read/.test(host.textContent), 'the next good read clears it');
  }
  process.stdout.write('Reading\n');
  {
    const column = new Node('div'), logHost = new Node('div');
    column.appendChild(logHost);
    const logs = [];
    let on = true, reads = 0, tick = null, shown = null, answer = async () => [L()];
    start({ doc, logHost, read: () => { reads += 1; return answer(); }, onScreen: () => on, every: (fn, ms) => { tick = fn; assert(ms === 5000, 'every 5 seconds'); }, onShown: (fn) => { shown = fn; }, log: (x) => logs.push(x) });
    await settle();
    assert(column.kids[0].id === 'makoWaitingWorkers' && column.kids[1] === logHost && /tests/.test(column.textContent), 'the card goes right above the conversation');
    on = false; await tick();
    assert(reads === 1, 'nothing is read while the tab is away');
    on = true; answer = async () => { throw new Error('PRIVATE'); };
    await tick(); await shown();
    assert(reads === 3 && logs.join() === 'read-failed' && !column.textContent.includes('PRIVATE'), 'a read that keeps failing is in Logs once');
  }
  process.stdout.write('The real lane-after.js\n');
  {
    const st = { pane: { state: 'working', since: 't1' }, paused: false, receipt: null };
    const after = createLaneAfter({
      panes: () => [{ pane_id: 'p1', caller_id: 'mako-1', plan_id: 'plan-1', lane_id: 'build' }],
      status: async () => st.pane, receipt: async () => st.receipt, laneHeld: () => null, isPaused: () => st.paused,
      start: async () => ({ refusal: { code: 'tier_needs_start', message: 'tests waits for "start"' } }), tell() {}, log() {}, now: () => 1e6,
    });
    const host = new Node('div');
    const card = createWaitingCard(doc, host);
    const look = async () => { await after.tick(); const r = readWaiting(after.view()); card.show(r); return r; };
    after.onEvent({ type: 'plan_proposed', caller_id: 'mako-1', plan_id: 'plan-1', plan: { lanes: [{ lane_id: 'build' }, { lane_id: 'tests', after: ['build'] }] } });
    let r = await look();
    assert(r.ok && r.unreadable === 0 && /tests waits: build has not finished\./.test(host.textContent) && host.textContent.includes(NOTE), 'its waiting worker is read and drawn');
    st.pane = { state: 'turn_ended', since: 't2' }; st.receipt = { receipt_state: 'ok', receipt: { outcome: 'done' } }; st.paused = true;
    r = await look();
    assert(r.unreadable === 0 && /is paused/.test(host.textContent), 'and one that Pause all stops');
    st.paused = false;
    r = await look();
    assert(r.unreadable === 0 && /tests needs you: tests waits for "start"\./.test(host.textContent), 'and one that needs his start');
  }
  process.stdout.write('Connected in the app\n');
  {
    const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
    assert(/\nhandleTrustedIpc\('composer-waiting-read', \(\) => composerApp\.lanesAfter\(\)\);/.test(read('..', 'main.js')), 'main.js: one fixed, sender-checked, read-only call');
    assert(/composerWaitingRead: \(\) => ipcRenderer\.invoke\('composer-waiting-read'\),/.test(read('..', 'preload.js')), 'preload.js sends nothing with it');
    assert(read('index.html').split('<script src="brain-waiting-lanes.js"></script>').length === 2, 'index.html loads the file once');
    const app = read('app.js');
    assert(app.split('ccBrainWaitingLanes.start({').length === 2 && /read: \(\) => cc\.composerWaitingRead\(\)/.test(app), 'app.js starts it once');
  }
  process.stdout.write(`\nbrain-waiting-lanes: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
