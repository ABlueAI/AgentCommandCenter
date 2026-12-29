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
  const cards = C.createQuestionCards(doc, host, { answer: (...a) => (o.answer || main.answer)(...a), log: (r) => logs.push(r) });
  const refresh = () => cards.show(C.readQuestions(main.read()));
  const buttons = () => host.all((n) => n.tag === 'button');
  return { broker, main, host, cards, logs, refresh, buttons, expire: () => timers.forEach((f) => f()), button: (t) => buttons().find((b) => b.textContent === t), box: () => host.all((n) => n.tag === 'textarea')[0] };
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
    assert(/Not sent: Mako did not answer/.test(r.host.textContent) && r.logs.join() === 'answer-refused,answer-failed', 'so is a call that fails; both are logged without the text');
    mode = 'ok';
    await click(r.button('Yes'));
    assert(/Sent to login/.test(r.host.textContent), 'and the next try goes through');
  }
  {
    let done;
    const r = rig({ answer: () => new Promise((res) => { done = res; }) });
    r.broker.ask('pane-1', { question: 'Go?', options: ['Yes', 'No'] });
    r.refresh();
    await click(r.button('Yes'));
    assert(r.buttons().every((b) => b.disabled) && /Sending/.test(r.host.textContent), 'while it is being sent no second answer can be pressed');
    r.broker.dropPane('pane-1');
    r.refresh();
    done({ ok: true, delivered: true });
    await settle();
    assert(/Sent to login/.test(r.host.textContent), 'a refresh in between doesn\'t overrule the answer\'s own result');
  }

  process.stdout.write('\nReading the list\n');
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
    assert(bad.unreadable === 3 && bad.questions.length === 1, 'an entry that can\'t be read is counted, the others are drawn');
    r.cards.show(bad);
    assert(/3 worker questions couldn't be read/.test(r.host.textContent) && /ok\?/.test(r.host.textContent), 'and the count is shown');
    for (const x of [undefined, [], { questions: [] }, { state: 'listening' }]) assert(C.readQuestions(x).ok === false, `a malformed answer is refused (${JSON.stringify(x)})`);
  }

  process.stdout.write('\napp.js brainQuestionsRefresh, run as written\n');
  {
    const src = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const from = src.indexOf('let brainQuestions = null;');
    const to = src.indexOf("// S81: the drawn conversation (docs/COMPOSER-V1.md V2)", from);
    assert(from > 0 && to > from, 'app.js has the question code before the conversation\'s');
    const col = el('section'); const log = el('div'); col.appendChild(log);
    let answer = async () => { throw new Error('secret text'); };
    const lines = []; const ticks = []; const sent = [];
    let onScreen = true;
    const ctx = { Promise, document: doc, brainStage: { convoLogHost: log }, cc: { composerQuestionsRead: () => answer(), composerQuestionAnswer: async (a) => { sent.push(a); return { ok: true, delivered: true }; } }, appendLog: (l) => lines.push(l), setInterval: (f, ms) => ticks.push([f, ms]), brainStageOnScreen: () => onScreen, brainTabShowing: () => true };
    ctx.window = { ccBrainConversation: C, addEventListener: () => {} };
    vm.createContext(ctx);
    vm.runInContext(src.slice(from, to), ctx);
    const starter = /\nfunction startBrainStage\(\) \{[\s\S]*?\n\}/.exec(src);
    assert(!!starter && /\n  brainQuestionsStart\(\);\n/.test(starter[0]), 'the brain tab starts it');
    ctx.brainQuestionsStart();
    await settle();
    assert(ticks.length === 1 && ticks[0][1] === 5000, 'it reads at once, then every 5 seconds');
    const tick = async () => { ticks[0][0](); await settle(); };
    await tick(); await tick();
    assert(lines.length === 1 && /read-failed/.test(lines[0]) && !/secret/.test(lines[0]), 'a read that keeps failing is logged once, without its message');
    assert(col.children[0].id === 'makoWorkerQuestions' && col.children[1] === log, 'the cards sit above the conversation');
    answer = async () => ({ state: 'listening', reason: null, questions: [{ question_id: 'q-1', pane_id: 'pane-1', lane_id: 'login', question: 'Go?', options: ['Yes', 'No'], waiting: true }] });
    onScreen = false;
    await tick();
    assert(!/Go\?/.test(col.textContent), 'nothing is read while the tab is hidden');
    onScreen = true;
    await tick();
    assert(/Go\?/.test(col.textContent) && !/can't be read/.test(col.textContent), 'the question shows and the failure line goes');
    await click(col.all((n) => n.tag === 'button')[0]);
    assert(JSON.stringify(sent) === JSON.stringify([{ question_id: 'q-1', answer: 'Yes' }]), 'his click sends the question\'s id and the answer, nothing else');
  }

  process.stdout.write(`\nworker-questions: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
run().catch((e) => { process.stderr.write(`worker-questions: the suite threw: ${e && e.stack}\n`); process.exit(1); });
