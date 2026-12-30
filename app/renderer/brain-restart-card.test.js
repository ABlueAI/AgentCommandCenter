'use strict';
// Run: node app/renderer/brain-restart-card.test.js
//
// S80 (docs/COMPOSER-V1.md "V5"): the "this was running when Mako stopped" card and its two buttons, on a
// small stand-in DOM. The card in the real window with real clicks is in
// brain-restart-app-integration.test.js; main's side is in composer/restart-card.test.js.

const { readCard, createRestartCards, start, MOVE_GUARD_MS, DONE_MS } = require('./brain-restart-card');
const { isBlueClick } = require('./brain-conversation');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.own = ''; this.parentNode = null; this.on = {}; this.disabled = false; }
  set textContent(t) { this.own = String(t); this.children = []; }
  get textContent() { return this.own + this.children.map((k) => k.textContent).join(' '); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { n.remove(); this.children.push(n); n.parentNode = this; return n; }
  insertBefore(n, ref) { this.children.splice(this.children.indexOf(ref), 0, n); n.parentNode = this; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((k) => k !== this); this.parentNode = null; } }
  replaceChildren() { this.children = []; }
  addEventListener(t, fn) { this.on[t] = fn; }
  find(k, v) { for (const c of this.children) { if (k in c.attrs && (v === undefined || c.attrs[k] === v)) return c; const f = c.find(k, v); if (f) return f; } return null; }
}
const doc = { createElement: (t) => new Node(t) };
const CLICK = { isTrusted: true, type: 'click' };
const READY = { ready: true };
const NEEDS = (code) => ({ ready: false, code, reason: `${code} words` });
const TASK = (o) => ({ task_id: 'login', lane_id: 'build', repo: 'shop', tier: 1, last_seen: 'working', busy: false, restart: READY, ...o });
const ANSWER = (tasks, o) => ({ ok: true, show: true, unreadable: null, problems: 0, tasks, ...o });
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

function rig(o = {}) {
  const host = new Node('div');
  const clock = { t: 1000 }, calls = [], logs = [];
  const say = (name, fn) => async (a) => { calls.push([name, a]); return fn ? fn(a) : { ok: true }; };
  const cards = createRestartCards(doc, host, { restart: say('restart', o.restart), drop: say('drop', o.drop), askPhrase: say('phrase', o.phrase), isBlueClick, log: (r) => logs.push(r), now: () => clock.t });
  const row = (lane = 'build') => host.find('data-restart', `login ${lane}`);
  const button = (action, lane) => { const r = row(lane); return r && r.find('data-action', action); };
  const status = (lane) => row(lane).find('data-restart-status').textContent;
  return { host, clock, calls, logs, cards, row, button, status, show: (tasks, x) => cards.show(readCard(ANSWER(tasks, x))), later: () => { clock.t += MOVE_GUARD_MS; } };
}

async function main() {
  process.stdout.write('Restart\n');
  {
    const r = rig();
    r.show([]);
    assert(r.host.children.length === 0, 'nothing was running: no card');
    r.show([TASK()]);
    assert(/This was running when Mako stopped/.test(r.host.textContent) && /build \(a worker on login, in shop\)/.test(r.host.textContent) && /in the middle of its work/.test(r.host.textContent), 'it names the worker, its task, its project and what it was doing');
    const b = r.button('restartWorker');
    b.on.click(CLICK);
    assert(r.calls.length === 0 && /just moved/.test(r.status()), 'a click just after the rows moved does nothing and says so');
    r.later();
    b.on.click({ isTrusted: false, type: 'click' });
    assert(r.calls.length === 0 && /your own click/.test(r.status()), 'a click from code does nothing');
    b.on.click(CLICK); b.on.click(CLICK);
    await settle();
    assert(JSON.stringify(r.calls) === JSON.stringify([['restart', { task_id: 'login', lane_id: 'build' }]]), 'Blue\'s click restarts it, once');
    assert(/back in a new pane\. It waits there until Mako gives it work/.test(r.status()) && !r.button('restartWorker') && !r.button('dropWorker'), 'and the row says so, with no buttons left');
    r.show([]);
    assert(r.cards.size() === 1, 'that stays up for a moment');
    r.clock.t += DONE_MS; r.show([]);
    assert(r.host.children.length === 0, 'and then the card leaves');
  }
  process.stdout.write('Tier 2 and 3\n');
  {
    const r = rig();
    r.show([TASK({ tier: 2, restart: NEEDS('tier_needs_start') })]);
    r.later(); r.button('restartWorker').on.click(CLICK); await settle();
    assert(r.calls[0][1].approval === 'start', 'Tier 2: his click is his "start"');
    let phrase = { ok: false, reason: 'cancelled' };
    const p = rig({ phrase: () => phrase });
    p.show([TASK({ tier: 3, restart: NEEDS('tier_needs_phrase') })]);
    assert(p.button('restartWorker').textContent === 'Restart with your safe phrase', 'Tier 3: the button says the phrase comes first');
    p.later(); p.button('restartWorker').on.click(CLICK); await settle();
    assert(p.calls.map((c) => c[0]).join() === 'phrase' && /Not done: cancelled\./.test(p.status()) && p.logs.length === 0, 'without the phrase nothing restarts');
    phrase = { ok: true };
    p.button('restartWorker').on.click(CLICK); await settle();
    assert(p.calls.map((c) => c[0]).join() === 'phrase,phrase,restart' && !('approval' in p.calls[2][1]), 'with it the restart goes on, and the click stands in for nothing');
  }
  process.stdout.write('Drop\n');
  {
    const r = rig();
    r.show([TASK({ restart: NEEDS('files_not_on_record') })]);
    assert(!r.button('restartWorker') && /can't be restarted now: files_not_on_record words/.test(r.host.textContent), 'one that can\'t be restarted says why and offers only Drop');
    r.later();
    r.button('dropWorker').on.click(CLICK); await settle();
    assert(r.calls.length === 0 && r.button('dropWorker').textContent === 'Yes, drop it' && /can't be restarted\. Its folder/.test(r.status()), 'the first click only asks');
    r.button('dropWorker').on.click(CLICK); await settle();
    assert(r.calls.length === 1 && r.calls[0][0] === 'drop' && /build is dropped/.test(r.status()), 'the second drops it');
  }
  process.stdout.write('What goes wrong is said\n');
  {
    for (const [what, answer, words, log] of [
      ['a refusal', async () => ({ ok: false, reason: 'the Composer is not started.' }), /^Not done: the Composer is not started\.$/, 'restart-refused'],
      ['no answer', async () => { throw new Error('PRIVATE'); }, /^Not done: Mako did not answer/, 'restart-failed'],
    ]) {
      const r = rig({ restart: answer });
      r.show([TASK()]); r.later(); r.button('restartWorker').on.click(CLICK); await settle();
      assert(words.test(r.status()) && r.button('restartWorker').disabled === false && r.logs.join() === log && !r.host.textContent.includes('PRIVATE'), `${what}: the row says so and can be clicked again`);
      r.show([TASK()]);
      assert(words.test(r.status()), 'and the next read leaves the words up');
    }
    const r = rig();
    r.show([TASK(), TASK(), TASK({ lane_id: 'BAD ID' }), null, TASK({ lane_id: 'x', last_seen: 'toString' })]);
    assert(r.cards.size() === 1 && /4 workers couldn't be shown/.test(r.host.textContent), 'one that can\'t be read is counted, and hides no other');
    r.cards.show(readCard({ ok: false, reason: 'settings locked' }));
    assert(r.cards.size() === 1 && /can't read what was running when it stopped \(settings locked\)/.test(r.host.textContent), 'a failed read is said and keeps the rows');
    r.show([TASK()]);
    assert(!r.host.find('data-restart-note').textContent, 'the next good read clears it');
  }
  process.stdout.write('Mako\'s record can\'t be read\n');
  {
    const r = rig();
    r.show([], { problems: 2 });
    assert(/2 lines of Mako's record couldn't be read, so a worker may be missing/.test(r.host.textContent), 'lines that can\'t be read are named, with no worker to show');
    r.host.find('data-action', 'closeRestartNote').on.click({ isTrusted: false, type: 'click' });
    assert(r.host.children.length === 1, 'code can\'t close it');
    r.host.find('data-action', 'closeRestartNote').on.click(CLICK);
    r.show([], { problems: 2 });
    assert(r.host.children.length === 0, 'Blue can, and the same line stays away');
    r.show([], { unreadable: 'the file is locked' });
    assert(/can't tell what was running: the file is locked/.test(r.host.textContent), 'another problem shows again');
    r.show([TASK()], { problems: 1 });
    assert(!r.host.find('data-action', 'closeRestartNote'), 'with a worker on the card there is no Close: each worker is restarted or dropped');
  }
  process.stdout.write('Clicks while things move\n');
  {
    let done = null;
    const r = rig({ restart: () => new Promise((res) => { done = res; }) });
    r.show([TASK(), TASK({ lane_id: 'tests' })]);
    r.later(); r.button('restartWorker').on.click(CLICK); await settle();
    r.show([TASK({ busy: true }), TASK({ lane_id: 'tests' })]);
    assert(/One moment/.test(r.status()) && r.cards.size() === 2, 'a read during the restart leaves the row');
    r.later(); done({ ok: true }); await settle();
    r.button('dropWorker', 'tests').on.click(CLICK);
    assert(/just moved/.test(r.status('tests')), 'the buttons that went move the rows below: a click then does nothing');
    r.show([TASK({ lane_id: 'tests', restart: NEEDS('paused') })]);
    assert(/can't be restarted now: paused words/.test(r.row('tests').textContent) && !r.button('restartWorker', 'tests'), 'a row whose answer changed is drawn again');
    r.show([TASK({ lane_id: 'tests', busy: true })]);
    assert(!r.button('dropWorker', 'tests') && /One moment/.test(r.status('tests')), 'one under way since before the window loaded has no buttons');
  }
  process.stdout.write('Reading\n');
  {
    const column = new Node('div'), logHost = new Node('div');
    column.appendChild(logHost);
    const logs = [];
    let on = true, reads = 0, tick = null, shown = null;
    let answer = async () => ANSWER([TASK()]);
    const s = start({ doc, logHost, isBlueClick, restart: async () => ({ ok: true }), drop: async () => ({ ok: true }), askPhrase: async () => ({ ok: true }), read: () => { reads += 1; return answer(); }, onScreen: () => on, every: (fn, ms) => { tick = fn; assert(ms === 5000, 'every 5 seconds'); }, onShown: (fn) => { shown = fn; }, log: (x) => logs.push(x) });
    await settle();
    assert(column.children[0].id === 'makoRestartCard' && column.children[1] === logHost && s.cards.size() === 1, 'the card goes right above the conversation');
    on = false; await tick();
    assert(reads === 1, 'nothing is read while the tab is away');
    on = true; answer = async () => { throw new Error('x'); };
    await tick(); await tick(); await shown();
    assert(reads === 4 && logs.join() === 'read-failed' && s.cards.size() === 1, 'a read that keeps failing is in Logs once');
    answer = async () => ANSWER([]); await tick(); answer = async () => { throw new Error('x'); }; await tick();
    assert(logs.length === 2, 'and once more after a good one');
  }
  process.stdout.write(`\nbrain-restart-card: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
