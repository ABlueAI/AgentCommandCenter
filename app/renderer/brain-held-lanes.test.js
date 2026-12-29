'use strict';
// Run: node app/renderer/brain-held-lanes.test.js
//
// S97 / S80: the card of a worker Mako holds for Blue, and the click that lets it go on, on a small
// stand-in DOM; the real composer-app.js checks the click's input. The card in the real window with real
// clicks is in brain-app-integration.test.js; the core's hold and release in composer/trust-dispatch.test.js.

const fs = require('fs');
const path = require('path');
const { readHeld, createHeldCards, start, MOVE_GUARD_MS, DONE_MS } = require('./brain-held-lanes');
const { isBlueClick } = require('./brain-conversation');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
class Node {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.own = ''; this.parentNode = null; this.on = {}; }
  set textContent(t) { this.own = String(t); this.kids = []; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { n.remove(); this.kids.push(n); n.parentNode = this; return n; }
  insertBefore(n, ref) { this.kids.splice(this.kids.indexOf(ref), 0, n); n.parentNode = this; }
  remove() { if (this.parentNode) { this.parentNode.kids = this.parentNode.kids.filter((k) => k !== this); this.parentNode = null; } }
  replaceChildren() { this.kids = []; }
  addEventListener(t, fn) { this.on[t] = fn; }
  find(k, v) { for (const c of this.kids) { if (k in c.attrs && (v === undefined || c.attrs[k] === v)) return c; const f = c.find(k, v); if (f) return f; } return null; }
}
const doc = { createElement: (t) => new Node(t) };
const CLICK = { isTrusted: true, type: 'click' };
const HELD = (o) => ({ pane_id: 'pty1', lane_id: 'build', task_id: 'login-page', reason: 'facts unreadable (outcome)', still: null, ...o });
const settle = () => new Promise((r) => setImmediate(r));

function rig(answer) {
  const host = new Node('div');
  const clock = { t: 1000 }, asked = [], logs = [];
  const cards = createHeldCards(doc, host, { release: (id) => { asked.push(id); return answer(id); }, isBlueClick, log: (r) => logs.push(r), now: () => clock.t });
  const show = (lanes) => { cards.show(readHeld(lanes)); };
  const button = (id = 'pty1') => { const c = host.find('data-pane', id); return c && c.find('data-action', 'releaseWorker'); };
  const status = () => host.find('data-held-status').textContent;
  return { host, clock, asked, logs, cards, show, button, status, later: () => { clock.t += MOVE_GUARD_MS; } };
}

async function main() {
  process.stdout.write('The card\n');
  {
    const r = rig(async () => ({ ok: true }));
    r.show([]);
    assert(r.host.textContent === '', 'nobody held: nothing is drawn');
    r.show([HELD()]);
    assert(/build \(a worker on login-page\) gets no new work/.test(r.host.textContent) && /facts unreadable \(outcome\)/.test(r.host.textContent), 'it names the worker, its task and why');
    const b = r.button();
    b.on.click(CLICK);
    assert(r.asked.length === 0 && /just moved/.test(r.status()), 'a click just after the cards moved does nothing and says so');
    r.later();
    b.on.click({ isTrusted: false, type: 'click' });
    assert(r.asked.length === 0 && /your own click/.test(r.status()), 'a click from code does nothing');
    b.on.click(CLICK); b.on.click(CLICK);
    await settle();
    assert(r.asked.join() === 'pty1' && /no longer holds build, so it can get new work/.test(r.status()) && r.button() === null, 'Blue\'s click lets it go on, once, and the card says so');
    r.show([]);
    assert(r.cards.size() === 1, 'that stays up for a moment');
    r.clock.t += DONE_MS;
    r.show([]);
    assert(r.cards.size() === 0 && r.host.textContent === '', 'and then leaves');
    r.show([HELD()]); r.later(); r.button().on.click(CLICK); await settle();
    r.show([HELD({ reason: 'words not stored' })]);
    assert(/words not stored/.test(r.host.textContent) && r.button() !== null, 'held again right after: a new card with its button and the new reason');
  }
  process.stdout.write('A worker that gets no work either way\n');
  for (const [still, words] of [['stopped', /stopped for writing outside its files/], ['review', /runs only once/], ['failed', /failed twice/], ['gone', /has ended/]]) {
    const r = rig(async () => ({ ok: true }));
    r.show([HELD()]);
    r.show([HELD({ still })]);
    assert(words.test(r.host.textContent) && r.button().textContent === 'Close this card', `${still}: the card changes to say so, and offers no work`);
    r.later(); r.button().on.click(CLICK); await settle();
    assert(r.asked.length === 1 && !/new work/.test(r.status()), 'its click promises none');
  }
  process.stdout.write('Clicks while things move\n');
  {
    let done = null;
    const r = rig(() => new Promise((res) => { done = res; }));
    r.show([HELD(), HELD({ pane_id: 'pty2', lane_id: 'tests' }), HELD({ pane_id: 'pty3', lane_id: 'docs' })]);
    r.later(); r.button().on.click(CLICK); await settle();
    r.show([HELD({ pane_id: 'pty2', lane_id: 'tests' }), HELD({ pane_id: 'pty3', lane_id: 'docs' })]);
    assert(r.button() !== null, 'a read between his click and the answer leaves the card');
    r.later(); done({ ok: true }); await settle();
    assert(/no longer holds build/.test(r.status()), 'and the answer is still shown');
    r.button('pty2').on.click(CLICK);
    assert(r.asked.join() === 'pty1', 'the button row that went moves the cards below: a click then does nothing');
    r.later(); r.show([HELD({ pane_id: 'pty3', lane_id: 'docs' })]);
    r.button('pty3').on.click(CLICK);
    assert(r.asked.join() === 'pty1', 'nor right after a card above has gone');
    r.later(); r.cards.show({ ok: false, reason: 'x' });
    r.button('pty3').on.click(CLICK);
    assert(r.asked.join() === 'pty1', 'nor right after the note appears');
    r.later(); r.button('pty3').on.click(CLICK); await settle();
    assert(r.asked.join() === 'pty1,pty3', 'half a second later it does');
  }
  process.stdout.write('What goes wrong is said\n');
  {
    for (const [what, answer, words, log] of [
      ['a refusal', async () => ({ ok: false, reason: 'Mako does not hold this worker any more' }), /^Not done: Mako does not hold this worker any more\.$/, 'release-refused'],
      ['no answer', async () => { throw new Error('PRIVATE'); }, /^Not done: Mako did not answer; this card goes by itself/, 'release-failed'],
    ]) {
      const r = rig(answer);
      r.show([HELD()]); r.later(); r.button().on.click(CLICK); await settle();
      assert(words.test(r.status()) && r.button().disabled === false && r.logs.join() === log && !r.host.textContent.includes('PRIVATE'), `${what}: the card says so and can be clicked again`);
      r.show([]);
      assert(r.cards.size() === 0, 'and leaves once nothing holds the worker');
    }
    const r = rig(async () => ({ ok: true }));
    r.show([HELD(), HELD({ pane_id: 'pty2', lane_id: null, task_id: null }), { pane_id: 'BAD ID', reason: 'x' }, null]);
    assert(r.cards.size() === 2 && /pty2 \(a worker\)/.test(r.host.textContent) && /2 held workers couldn't be read/.test(r.host.textContent), 'one that can\'t be read is counted, and hides no other');
    r.cards.show(readHeld({ nope: 1 }));
    assert(r.cards.size() === 2 && /can't read which workers it holds/.test(r.host.textContent), 'a failed read is said and keeps the cards');
    r.show([HELD()]);
    assert(r.cards.size() === 1 && !/can't read|couldn't be read/.test(r.host.textContent), 'the next good read clears it');
  }
  process.stdout.write('Reading\n');
  {
    const column = new Node('div'), logHost = new Node('div');
    column.appendChild(logHost);
    const logs = [];
    let on = true, reads = 0, tick = null, shown = null;
    let answer = async () => [HELD()];
    const s = start({ doc, logHost, isBlueClick, release: async () => ({ ok: true }), read: () => { reads += 1; return answer(); }, onScreen: () => on, every: (fn, ms) => { tick = fn; assert(ms === 5000, 'every 5 seconds'); }, onShown: (fn) => { shown = fn; }, log: (x) => logs.push(x) });
    await settle();
    assert(column.kids[0].attrs.id === undefined && column.kids[0].id === 'makoHeldWorkers' && column.kids[1] === logHost && s.cards.size() === 1, 'the cards go right above the conversation');
    on = false; await tick();
    assert(reads === 1, 'nothing is read while the tab is away');
    on = true; answer = async () => { throw new Error('x'); };
    await tick(); await tick(); await shown();
    assert(reads === 4 && logs.join() === 'read-failed' && s.cards.size() === 1, 'a read that keeps failing is in Logs once');
    answer = async () => []; await tick(); answer = async () => { throw new Error('x'); }; await tick();
    assert(logs.length === 2, 'and once more after a good one');
  }
  process.stdout.write('Main\'s side\n');
  {
    const { createComposerApp } = require('../composer/composer-app');
    const logs = [];
    const fn = () => null;
    const c = createComposerApp({ net: {}, log: (l) => logs.push(l), makeGuard: fn, getEventLog: fn, getSafePhrase: fn, launch: fn, mintSessionId: fn, repos: fn, buildMode: fn, sleep: fn, notify: fn, onEvent: fn, onNotDelivered: fn });
    assert((await c.heldLanes()).length === 0 && c.releaseHeld({ pane_id: 'pty1' }).ok === false && /not started/.test(logs[0]), 'before the Composer runs nobody is held, and a release is refused and named in Logs');
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert(/\nhandleTrustedIpc\('composer-held-read', \(\) => composerApp\.heldLanes\(\)\);\r?\nhandleTrustedIpc\('composer-lane-release', \(input\) => composerApp\.releaseHeld\(input\)\);/.test(main), 'main.js: two fixed, sender-checked calls');
    assert(/composerLaneRelease: \(paneId\) => ipcRenderer\.invoke\('composer-lane-release', \{ pane_id: paneId \}\),/.test(preload), 'preload.js sends only the pane id');
  }
  process.stdout.write(`\nbrain-held-lanes: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
