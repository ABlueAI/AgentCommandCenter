'use strict';
// Run: node app/renderer/worker-questions.test.js
// S80 part 2c (d): a worker's question as a card on the brain tab (docs/COMPOSER-V1.md V2, V2b),
// against the real ask broker (composer/worker-server.js) and a small DOM stub. app.js's own wiring
// is run as written. The real window: brain-app-integration.test.js.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const C = require('./brain-conversation');
const { createAskBroker } = require('../composer/worker-server');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

function el(tag) {
  const n = {
    tag, children: [], attrs: {}, listeners: {}, parentNode: null, className: '', id: '', value: '', disabled: false, readOnly: false, own: '',
    set textContent(v) { n.own = String(v); n.children = []; }, get textContent() { return n.own + n.children.map((c) => c.textContent).join(''); },
    set innerHTML(_v) { throw new Error('innerHTML is never used'); },
    appendChild(c) { n.children.push(c); c.parentNode = n; return c; },
    insertBefore(c, ref) { n.children.splice(n.children.indexOf(ref), 0, c); c.parentNode = n; return c; },
    remove() { const p = n.parentNode; if (p) p.children = p.children.filter((x) => x !== n); n.parentNode = null; },
    replaceChildren(...cs) { n.children = []; cs.forEach((c) => n.appendChild(c)); },
    setAttribute(k, v) { n.attrs[k] = String(v); },
    addEventListener(t, f) { (n.listeners[t] = n.listeners[t] || []).push(f); },
    all(f, out = []) { for (const c of n.children) { if (f(c)) out.push(c); c.all(f, out); } return out; },
  };
  return n;
}
const doc = { createElement: el };
const settle = () => new Promise((r) => setTimeout(r, 0));
const click = async (b, over) => { for (const f of b.listeners.click) f({ isTrusted: true, type: 'click', ...over }); await settle(); };

// The broker behind the same answer shape as composer-app.js questions() and answerQuestion().
function rig(o = {}) {
  let ids = 0;
  const timers = [];
  const broker = createAskBroker({ log: { append: () => ({ ok: true }) }, onEvent: () => {}, randomId: () => `t${++ids}`, setTimer: (f) => { timers.push(f); return f; }, clearTimer: () => {} });
  const main = {
    state: 'listening', reason: null,
    read: () => ({ state: main.state, reason: main.reason, questions: broker.pending().map((q) => ({ ...q, lane_id: q.pane_id === 'pane-1' ? 'login' : null })) }),
    answer: async (id, text) => {
      main.sent.push(text);
      const r = broker.answer(id, text);
      return r.ok && !r.delivered ? { ok: false, delivered: false, reason: r.reason } : r;
    },
    sent: [],
  };
  const host = el('div');
  const logs = [];
  const clock = { t: 0, step: 1000 }; // each look at it is a second later, so no click counts as "just moved"
  const cards = C.createQuestionCards(doc, host, { answer: (...a) => (o.answer || main.answer)(...a), log: (r, e) => logs.push(e ? `${r}:${e.name}` : r), now: () => { clock.t += clock.step; return clock.t; } });
  const refresh = () => cards.show(C.readQuestions(main.read()));
  const buttons = () => host.all((n) => n.tag === 'button');
  return { clock, broker, main, host, cards, logs, refresh, buttons, expire: () => timers.forEach((f) => f()), button: (t) => buttons().find((b) => b.textContent === t), box: () => host.all((n) => n.tag === 'textarea')[0] };
}

async function run() {
  process.stdout.write('\nA question with buttons\n');
  {
    const r = rig();
    r.refresh();
    assert(r.host.children.length === 0, 'no question: nothing is drawn');
    const asked = r.broker.ask('pane-1', { question: 'Which <b>store</b>?', options: ['Adapter', 'Port'] });
    r.refresh();
    assert(/login \(a worker\) asks:/.test(r.host.textContent) && /Which <b>store<\/b>\?/.test(r.host.textContent), 'the card names the lane and shows the question as text');
    assert(r.buttons().map((b) => b.textContent).join() === 'Adapter,Port' && !r.box(), 'one button per answer, and no text box');
    const first = r.host.children[0];
    r.refresh();
    assert(r.host.children.length === 1 && r.host.children[0] === first, 'a refresh keeps the same card');
    await click(r.button('Port'), { isTrusted: false });
    assert(r.main.sent.length === 0 && /Only your own click/.test(r.host.textContent), 'a click from code answers nothing');
    await click(r.button('Port'));
    const got = await asked;
    assert(got.answered === true && got.answer === 'Port', 'his click reaches the worker as its answer');
    assert(/Sent to login: Port/.test(r.host.textContent) && r.buttons().length === 0, 'the card says so, with nothing left to press');
    r.refresh();
    assert(r.host.children.length === 0 && r.cards.size() === 0, 'and leaves at the next refresh');
  }

  process.stdout.write('\nA question he types an answer to\n');
  {
    const r = rig();
    const asked = r.broker.ask('pane-2', { question: 'What should the button say?' });
    r.refresh();
    assert(/pane-2 \(a worker\) asks:/.test(r.host.textContent), 'a pane with no lane name is named by its id');
    await click(r.button('Answer'));
    assert(r.main.sent.length === 0 && /Type an answer first/.test(r.host.textContent), 'an empty answer is not sent');
    r.box().value = 'Save now';
    r.refresh();
    assert(r.box().value === 'Save now', 'a refresh keeps what he is typing');
    await click(r.button('Answer'));
    assert((await asked).answer === 'Save now', 'the typed answer reaches the worker');
  }

  process.stdout.write('\nWhen it can\'t reach the worker\n');
  {
    const r = rig();
    r.broker.ask('pane-1', { question: 'Go on?', options: ['Yes', 'No'] });
    r.refresh();
    r.expire(); // the wait ran out between two refreshes
    await click(r.button('Yes'));
    assert(/had already stopped waiting, so your answer did not reach it/.test(r.host.textContent) && !/Sent/.test(r.host.textContent), 'a late answer is never shown as sent');
    r.refresh();
    assert(r.host.children.length === 1, 'and that card stays');
    await click(r.button('Close'), { isTrusted: false });
    assert(r.host.children.length === 1, 'a click from code doesn\'t close it');
    await click(r.button('Close'));
    assert(r.host.children.length === 0 && r.main.sent.length === 1, 'until he closes it, which sends nothing more');
  }
  {
    const r = rig();
    const asked = r.broker.ask('pane-1', { question: 'Go on?', options: ['Yes', 'No'] });
    r.refresh();
    r.expire();
    r.refresh();
    assert((await asked).answered === false && /stopped waiting for an answer/.test(r.host.textContent) && r.buttons().map((b) => b.textContent).join() === 'Close', 'a question nobody waits for says so and offers only Close');
    await click(r.button('Close'));
    assert(r.broker.pending().length === 0 && r.host.children.length === 0, 'closing it frees the worker\'s place for a new question');
  }
  {
    const r = rig();
    r.broker.ask('pane-2', { question: 'Name?' });
    r.refresh();
    r.box().value = 'half an ans';
    r.broker.dropPane('pane-2');
    r.refresh();
    assert(/closed before you answered/.test(r.host.textContent) && r.box().value === 'half an ans' && r.box().readOnly, 'a worker that ended: the card says so and keeps his words');
    await click(r.button('Close'));
    assert(r.host.children.length === 0 && r.main.sent.length === 0, 'and Close only takes it away');
  }
  {
    let mode = 'refuse';
    const r = rig({ answer: async (...a) => { if (mode === 'throw') throw new Error('x'); if (mode === 'refuse') return { ok: false, reason: 'the Composer is not started' }; return r.main.answer(...a); } });
    r.broker.ask('pane-1', { question: 'Go?', options: ['Yes', 'No'] });
    r.refresh();
    await click(r.button('Yes'));
    assert(/Not sent: the Composer is not started/.test(r.host.textContent) && !r.button('Yes').disabled, 'a refusal is shown with its reason, and he can try again');
    mode = 'throw';
    await click(r.button('Yes'));
    assert(/Not sent: Mako did not answer/.test(r.host.textContent) && r.logs.join() === 'answer-refused,answer-failed:Error', 'so is a call that fails; both are logged without the text');
    mode = 'ok';
    await click(r.button('Yes'));
    assert(/Sent to login/.test(r.host.textContent), 'and the next try goes through');
  }
  {
    let done; let calls = 0;
    const r = rig({ answer: () => { calls += 1; return new Promise((res) => { done = res; }); } });
    r.broker.ask('pane-1', { question: 'Go?', options: ['Yes', 'No'] });
    r.refresh();
    await click(r.button('Yes'));
    assert(r.buttons().every((b) => b.disabled) && /Sending/.test(r.host.textContent), 'while it is being sent no second answer can be pressed');
    const before = calls;
    await click(r.button('No'));
    assert(calls === before && calls === 1, 'and a second click sends nothing');
    r.broker.dropPane('pane-1');
    r.refresh();
    done({ ok: true, delivered: true });
    await settle();
    assert(/Sent to login/.test(r.host.textContent), 'a refresh in between doesn\'t overrule the answer\'s own result');
  }

  {
    let mode = 'refuse';
    const r = rig({ answer: async (...a) => { if (mode === 'throw') throw new TypeError('x'); if (mode === 'refuse') return { ok: false, reason: 'busy' }; return r.main.answer(...a); } });
    const asked = r.broker.ask('pane-2', { question: 'Name?' });
    r.expire();
    r.refresh();
    assert((await asked).answered === false && r.buttons().map((b) => b.textContent).join() === 'Close', 'a question first seen after the wait offers only Close');
    await click(r.button('Close'));
    assert(/Not closed: busy\. Try again/.test(r.host.textContent) && !r.button('Close').disabled && r.logs.join() === 'close-refused', 'a refused close keeps the card and gives the reason');
    mode = 'throw';
    await click(r.button('Close'));
    assert(/Not closed: Mako did not answer/.test(r.host.textContent) && !r.button('Close').disabled && r.logs[1] === 'close-failed:TypeError', 'so does one that fails');
    mode = 'ok';
    await click(r.button('Close'));
    assert(r.broker.pending().length === 0 && r.host.children.length === 0, 'the next try closes it here and in main');
  }
  {
    const r = rig();
    r.broker.ask('pane-2', { question: 'Name?' });
    r.expire();
    r.refresh();
    r.broker.dropPane('pane-2');
    await click(r.button('Close')); // main has dropped it already: "no such question waiting"
    assert(r.host.children.length === 0, 'a question main no longer has closes too');
    r.broker.ask('pane-2', { question: 'Again?' });
    r.expire();
    r.refresh();
    r.main.sent.length = 0;
    r.broker.dropPane('pane-2');
    r.refresh();
    assert(/closed before you answered/.test(r.host.textContent), 'a worker that ends after the wait: the card says that');
    await click(r.button('Close'));
    assert(r.host.children.length === 0 && r.main.sent.length === 0, 'and its Close sends nothing');
  }
  {
    const r = rig();
    r.broker.ask('pane-1', { question: 'First?', options: ['Yes', 'No'] });
    r.refresh();
    r.clock.step = 100;
    await click(r.button('Yes'));
    assert(r.main.sent.length === 0 && /had just moved, so nothing was sent/.test(r.host.textContent), 'a click right after a card came sends nothing and says so');
    r.clock.step = 1000;
    await click(r.button('Yes'));
    assert(r.main.sent.join() === 'Yes', 'the next one does');
  }
  {
    const r = rig();
    r.broker.ask('pane-1', { question: 'First?', options: ['Yes', 'No'] });
    r.broker.ask('pane-2', { question: 'Second?', options: ['Up', 'Down'] });
    r.refresh();
    await click(r.button('Yes'));
    r.refresh(); // the first card leaves, nothing is added
    r.clock.step = 0;
    await click(r.button('Up'));
    assert(!/First/.test(r.host.textContent) && r.main.sent.join() === 'Yes', 'nor does one right after another card left, when this one moved into its place');
  }
  {
    const r = rig();
    r.broker.ask('pane-1', { question: 'Go on?', options: ['Yes', 'No'] });
    r.refresh();
    r.expire();
    await click(r.button('Yes'));
    r.clock.step = 0;
    await click(r.button('Close')); // the second half of a double click
    assert(/did not reach it/.test(r.host.textContent), 'a double click on a late answer doesn\'t close the card before he can read it');
  }

  process.stdout.write('\nReading the list\n');
  {
    const r = rig();
    r.broker.ask('pane-2', { question: 'Name?' });
    r.refresh();
    r.box().value = 'half';
    r.cards.show({ ok: false, reason: 'read-failed' });
    assert(r.box().value === 'half' && r.button('Answer') && /can't be read/.test(r.host.textContent), 'a failed read keeps the open card and his words');
    r.main.state = 'failed'; r.main.reason = 'EPIPE';
    r.broker.dropPane('pane-2');
    r.refresh();
    assert(/connection to its workers stopped/.test(r.host.textContent) && !/worker ended/.test(r.host.textContent), 'when the connection failed, the card doesn\'t blame the worker');
  }
  {
    const broken = { createElement: (t) => { const n = el(t); if (t === 'article') { const set = n.setAttribute; n.setAttribute = (k, v) => { if (v === 'q-bad') throw new TypeError('x'); set(k, v); }; } return n; } };
    const host = el('div');
    const cards = C.createQuestionCards(broken, host, { answer: async () => ({}), log: () => {} });
    let threw = null;
    try { cards.show({ ok: true, unreadable: 0, down: null, questions: [{ question_id: 'q-bad', question: 'a', options: null, waiting: true, who: 'a' }, { question_id: 'q-good', question: 'Good?', options: null, waiting: true, who: 'b' }] }); } catch (e) { threw = e; }
    assert(threw instanceof TypeError && /Good\?/.test(host.textContent), 'a card that can\'t be drawn is told, and the others still show');
  }
  for (const bad of [{ question: ' ' }, { question: 'Go?', options: ['Yes', ' '] }]) {
    let why = '';
    try { rig().broker.ask('pane-1', bad); } catch (e) { why = e.message; }
    assert(/need words/.test(why), 'a question or button with no words is refused to the worker at once');
  }
  {
    const r = rig();
    r.main.state = 'failed'; r.main.reason = 'the pipe could not be opened (EADDRINUSE)';
    r.refresh();
    assert(/Workers can't ask you anything: the pipe could not be opened/.test(r.host.textContent), 'a listener that failed is said, not shown as "no questions"');
    r.main.state = 'not_started';
    r.refresh();
    assert(r.host.children.length === 0, 'before the Composer starts there is nothing to say');
    r.cards.show({ ok: false, reason: 'read-failed' });
    assert(/can't be read \(read-failed\)/.test(r.host.textContent), 'a failed read is shown');
    const bad = C.readQuestions({ state: 'listening', questions: [{ question_id: 'Q 1', question: 'x', options: null, waiting: true }, { question_id: 'q-1', question: 'x', options: [], waiting: true }, null, { question_id: 'q-2', question: 'ok?', options: null, waiting: true }] });
    assert(C.readQuestions({ state: 'listening', questions: [{ question_id: 'q-3', pane_id: 'pane-1', question: 'x', options: null, waiting: true, asked_at: 7 }] }).questions[0].at === 7 && bad.questions[0].at === null && bad.questions[0].pane === null, 'the pane and the time it asked are kept, or null');
    assert(bad.unreadable === 3 && bad.questions.length === 1, 'an entry that can\'t be read is counted, the others are drawn');
    r.cards.show(bad);
    assert(/3 worker questions couldn't be read/.test(r.host.textContent) && /ok\?/.test(r.host.textContent), 'and the count is shown');
    for (const x of [undefined, [], { questions: [] }, { state: 'listening' }, { state: 'odd', questions: [] }]) assert(C.readQuestions(x).ok === false, `a malformed answer is refused (${JSON.stringify(x)})`);
  }

  process.stdout.write('\napp.js brainQuestionsRefresh, run as written\n');
  {
    const src = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const from = src.indexOf('let brainQuestions = null;');
    const to = src.indexOf("// S81: the drawn conversation (docs/COMPOSER-V1.md V2)", from);
    assert(from > 0 && to > from, 'app.js has the question code before the conversation\'s');
    const col = el('section'); const log = el('div'); col.appendChild(log);
    let answer = async () => { throw new Error('secret text'); };
    const lines = []; const ticks = []; const sent = []; const heard = {}; let reads = 0;
    let onScreen = true;
    const ctx = { Promise, document: doc, brainStage: { convoLogHost: log }, cc: { composerQuestionsRead: () => { reads += 1; return answer(); }, composerQuestionAnswer: async (a) => { sent.push(a); return { ok: true, delivered: true }; } }, appendLog: (l) => lines.push(l), setInterval: (f, ms) => ticks.push([f, ms]), brainStageOnScreen: () => onScreen, brainTabShowing: () => true, brainConvoErrorKind: (e) => e.name };
    const stage = { notes: 0, draws: 0 };
    ctx.brainActivityNote = () => { stage.notes += 1; };
    const strip = [];
    ctx.needsYouStrip = { setAsks: (m) => strip.push([...m]) };
    const went = [];
    let layout = 'tabs';
    ctx.shell = { getState: () => ({ layout }), closeSettings: () => went.push('close'), setTab: (t) => went.push(t) };
    ctx.brainRefreshSoon = () => { stage.draws += 1; };
    vm.createContext(ctx);
    vm.runInContext(/\nlet brainAsking = new Map\(\);\n/.exec(src)[0], ctx);
    const asking = () => vm.runInContext('JSON.stringify([...brainAsking])', ctx);
    ctx.window = { ccBrainConversation: C, addEventListener: (t, f) => { heard[t] = f; } };
    vm.runInContext(src.slice(from, to), ctx);
    const starter = /\nfunction startBrainStage\(\) \{[\s\S]*?\n\}/.exec(src);
    assert(!!starter && /\n  brainQuestionsStart\(\);\n/.test(starter[0]), 'the brain tab starts it');
    ctx.brainQuestionsStart();
    await settle();
    assert(ticks.length === 1 && ticks[0][1] === 5000, 'it reads at once, then every 5 seconds');
    const tick = async () => { ticks[0][0](); await settle(); };
    await tick(); await tick();
    assert(lines.length === 1 && /read-failed: Error/.test(lines[0]) && !/secret/.test(lines[0]), 'a read that keeps failing is logged once, without its message');
    assert(col.children[0].id === 'makoWorkerQuestions' && col.children[1] === log, 'the cards sit above the conversation');
    answer = async () => ({ state: 'listening', reason: null, questions: [{ question_id: 'q-1', pane_id: 'pane-1', lane_id: 'login', question: 'Go?', options: ['Yes', 'No'], waiting: true, asked_at: 5 }] });
    onScreen = false; // it is read while the tab is hidden too, for the control room's strip
    const shown = vm.runInContext('brainQuestions', ctx).show;
    await tick();
    assert(JSON.stringify(strip) === '[[["pane-1",5]]]', 'the control room\'s strip hears it, with the brain tab hidden');
    onScreen = true;
    assert(/Go\?/.test(col.textContent) && !/can't be read/.test(col.textContent), 'the question shows and the failure line goes');
    assert(asking() === '[["pane-1",{"id":"q-1","at":5}]]' && stage.notes === 1 && stage.draws === 1, 'the stage hears which pane asks, and since when');
    await tick();
    assert(stage.draws === 1, 'the same question again redraws nothing');
    const asked = answer;
    answer = async () => { throw new Error('x'); };
    await tick();
    assert(/q-1/.test(asking()), 'a failed read keeps it, as the card stays');
    answer = async () => ({ ...(await asked()), questions: [{ ...(await asked()).questions[0], waiting: false }] });
    vm.runInContext('brainQuestions', ctx).show = () => {}; // the card itself is tested above
    await tick();
    assert(asking() === '[]' && stage.draws === 2, 'a worker that stopped waiting no longer counts');
    answer = asked;
    vm.runInContext('brainQuestions', ctx).show = shown;
    await tick();
    const look = { asked: null };
    ctx.document = { createElement: doc.createElement, querySelector: (s) => { look.asked = s; return look.card; } };
    look.card = { scrollIntoView: () => { look.scrolled = true; }, querySelector: () => null, focus: () => { look.focused = true; } };
    assert(vm.runInContext("brainQuestionShow('pane-1')", ctx) === true && look.scrolled && look.focused && look.asked === '#makoWorkerQuestions [data-question="q-1"]', 'Go to the question brings its card into view, on the card and not on a button');
    const go = (id) => vm.runInContext(`brainQuestionGoTo('${id}')`, ctx);
    assert(go('pane-1') === true && went.join() === 'close,brain', 'from the strip: the brain tab, then the card');
    layout = 'classic';
    assert(go('pane-1') === false && went.length === 2, 'the old layout has no brain tab, so the strip shows the pane');
    layout = 'tabs';
    assert(go('pane-9') === false && went.length === 2, 'a pane that asks nothing changes no tab');
    look.card = null;
    assert(vm.runInContext("brainQuestionShow('pane-1')", ctx) === false && vm.runInContext("brainQuestionShow('pane-9')", ctx) === false, 'a card that is gone is said');
    ctx.document = doc;
    const realShow = vm.runInContext('brainQuestions', ctx).show;
    lines.length = 0;
    vm.runInContext('brainQuestions', ctx).show = (r) => { if (r.ok) throw new TypeError('secret'); realShow(r); };
    await tick(); await tick();
    assert(lines.length === 1 && /draw-failed: TypeError/.test(lines[0]) && /can't be read \(draw-failed\)/.test(col.textContent), 'a drawing that keeps failing is shown on the tab and logged once');
    vm.runInContext('brainQuestions', ctx).show = realShow;
    await tick();
    assert(!/draw-failed/.test(col.textContent), 'and the line goes once it draws again');
    reads = 0;
    let free; const good = answer;
    answer = () => new Promise((r) => { free = () => good().then(r); });
    heard['mako-shell-change']();
    await settle();
    ticks[0][0](); await settle();
    assert(reads === 1, 'coming back to the tab reads at once, and only one read runs at a time');
    answer = good; free(); await settle(); await settle();
    await new Promise((r) => setTimeout(r, 600)); // past the just-moved guard
    await click(col.all((n) => n.tag === 'button')[0]);
    assert(JSON.stringify(sent) === JSON.stringify([{ question_id: 'q-1', answer: 'Yes' }]), 'his click sends the question\'s id and the answer, nothing else');
    assert(asking() === '[]', 'once the worker has it, the stage stops counting it, before the next read');
  }

  process.stdout.write(`\nworker-questions: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
run().catch((e) => { process.stderr.write(`worker-questions: the suite threw: ${e && e.stack}\n`); process.exit(1); });
