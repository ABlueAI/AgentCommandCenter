'use strict';
// Run: node app/composer/worker-question-alert.test.js
//
// S80 part 2c (d), V7: a worker's question shows a Windows toast and the taskbar badge. The real
// Composer (composer-app.js), its real ask pipe and shim, the real toast and badge code; the Windows
// calls (Notification, setOverlayIcon) are fakes, so this does not verify Windows drawing them.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createComposerApp } = require('./composer-app');
const { createAskBroker } = require('./worker-server');
const { createEventLog } = require('./event-log');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const buildMode = require('../build-mode');
const { createWorkerQuestionAlert } = require('./worker-question-alert');
const { createNeedsYouTaskbar } = require('../needs-you-taskbar');
const { createPaneStatusNotifications } = require('../pane-status/pane-status-notifications');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-question-alert-'));
const QUESTION = 'PRIVATE which folder?';

function desktop(o = {}) {
  const toasts = [], badges = [], focus = [], logs = [];
  let quiet = false;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(message) { super(); this.message = message; this.open = false; }
    show() { this.open = true; toasts.push(this); }
    close() { this.open = false; }
  }
  const win = {
    isDestroyed: () => false, isMinimized: () => true, restore: () => focus.push('restore'), show: () => focus.push('show'), focus: () => focus.push('focus'),
    setOverlayIcon: (img, text) => badges.push(text),
  };
  const shared = { platform: 'win32', getWindow: () => win, log: (l) => logs.push(l) };
  const notifications = createPaneStatusNotifications({ ...shared, Notification, isQuiet: () => quiet });
  const taskbar = createNeedsYouTaskbar({ ...shared, nativeImage: { createFromDataURL: () => ({}) } });
  const alert = createWorkerQuestionAlert({ notifications: o.notifications || notifications, taskbar: o.taskbar || taskbar, log: shared.log });
  const pane = (paneId, state) => { const v = { paneId, state, reason: null }; notifications.observe(v); taskbar.observe(v); };
  return { alert, notifications, taskbar, toasts, badges, focus, logs, pane, openToasts: () => toasts.filter((t) => t.open), setQuiet: (q) => { quiet = q; } };
}
// The real broker, with a hand-driven clock for the worker's 10-minute wait.
function broker(d) {
  const timers = [];
  let n = 0;
  const b = createAskBroker({
    log: { append: () => ({ ok: true }) }, onEvent: d.alert.observe, randomId: () => `id${++n}`,
    setTimer: (fn) => { timers.push(fn); return fn; }, clearTimer: (fn) => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); },
  });
  return { ...b, waitRunsOut: () => { for (const t of timers.splice(0)) t(); } };
}

async function until(cond) { for (let i = 0; i < 160 && !cond(); i++) await new Promise((r) => setTimeout(r, 25)); return cond(); }

async function main() {
  process.stdout.write('A question while Mako is minimized\n');
  {
    const d = desktop();
    const b = broker(d);
    const asked = b.ask('pty1', { question: QUESTION, options: ['app', 'docs'] });
    assert(d.toasts.length === 1 && d.toasts[0].message.title === 'Mako — a worker has a question' && d.toasts[0].message.silent === true, 'one silent toast says a worker has a question');
    assert(d.badges.join('|') === '1 pane needs you', 'the taskbar badge counts it');
    assert(!JSON.stringify([d.toasts[0].message, d.badges, d.logs]).includes('PRIVATE'), 'no word of the question is in the toast, the badge or Logs');
    d.toasts[0].emit('click');
    assert(d.focus.join() === 'restore,show,focus', 'a click on the toast brings Mako back');
    b.answer('q-id1', 'docs');
    await asked;
    assert(d.openToasts().length === 0 && d.badges[d.badges.length - 1] === '' && d.taskbar.waiting() === 0, 'Blue\'s answer takes both away');
  }
  for (const [what, end] of [['the worker\'s wait runs out', (b) => b.waitRunsOut()], ['its pane closes', (b) => b.dropPane('pty1')]]) {
    const d = desktop();
    const b = broker(d);
    b.ask('pty1', { question: QUESTION });
    assert(d.openToasts().length === 1 && d.taskbar.waiting() === 1, `a question waits (${what})`);
    end(b);
    assert(d.openToasts().length === 0 && d.taskbar.waiting() === 0, `${what}: nobody waits any more, so both go`);
  }

  process.stdout.write('Beside the pane\'s own state\n');
  {
    const d = desktop();
    const b = broker(d);
    d.pane('pty1', 'working');
    b.ask('pty1', { question: QUESTION });
    d.pane('pty1', 'working');
    assert(d.taskbar.waiting() === 1 && d.openToasts().length === 1, 'the pane still counted as working doesn\'t clear its question');
    d.pane('pty1', 'attention');
    assert(d.taskbar.waiting() === 1, 'a pane that needs Blue twice is one pane');
    d.pane('pty2', 'attention');
    assert(d.taskbar.waiting() === 2, 'another pane is counted too');
    b.answer('q-id1', 'app');
    assert(d.taskbar.waiting() === 2, 'the answer leaves what the panes themselves need');
    d.pane('pty1', 'working');
    b.ask('pty1', { question: QUESTION });
    b.ask('pty3', { question: QUESTION });
    assert(d.taskbar.waiting() === 3 && d.openToasts().filter((t) => /question/.test(t.message.title)).length === 2, 'two workers\' questions are two toasts');
    b.answer('q-id2', 'x');
    assert(d.taskbar.waiting() === 2 && d.openToasts().filter((t) => /question/.test(t.message.title)).length === 1, 'answering one leaves the other');
  }

  process.stdout.write('Quiet hours\n');
  {
    const d = desktop();
    const b = broker(d);
    d.setQuiet(true);
    b.ask('pty1', { question: QUESTION });
    b.ask('pty2', { question: QUESTION });
    assert(d.toasts.length === 0 && d.taskbar.waiting() === 2, 'nothing pops up; the badge still shows');
    b.waitRunsOut();
    b.ask('pty3', { question: QUESTION });
    d.setQuiet(false);
    d.notifications.releaseHeld();
    assert(d.toasts.length === 1 && d.taskbar.waiting() === 1, 'when they end, only a question still waiting pops up');
  }

  process.stdout.write('An alert that fails costs the worker nothing\n');
  {
    const boom = () => { throw new Error('PRIVATE'); };
    const d = desktop({ taskbar: { observeQuestion: boom }, notifications: { observe: boom } });
    const b = broker(d);
    b.ask('pty1', { question: QUESTION });
    assert(b.pending().length === 1, 'the question still waits for Blue');
    assert(d.logs.length === 2 && d.logs.every((l) => /could not be shown .*\(Error\)$/.test(l)), 'Logs name both failures');
    b.answer('q-id1', 'app');
    assert(d.logs.length === 4 && d.logs.slice(2).every((l) => /could not be taken away .*\(Error\)$/.test(l)) && !d.logs.join().includes('PRIVATE'), 'and an end that fails is named as that, without the error\'s words');
    const e = desktop();
    for (const x of [null, {}, { type: 'lane_started', pane_id: 'pty1' }, { type: 'claim_check', pane_id: 'pty1', question_id: 'q' }]) e.alert.observe(x);
    assert(e.toasts.length === 0 && e.badges.length === 0, 'any other event is ignored');
  }

  process.stdout.write('Through the real Composer and its ask pipe\n');
  {
    const d = desktop();
    const log = createEventLog({ dir: path.join(tmp, 'log') });
    const logs = [], events = [];
    let onWorkerQuestion = d.alert.observe;
    let refuse = null; // an event the brain tab's side fails on
    const c = createComposerApp({
      net, platform: process.platform === 'win32' ? 'win32' : 'linux', socketDir: tmp, log: (l) => logs.push(l),
      makeGuard: () => createLlmGuard({ detector: { status: () => ({ state: 'ready', reason: null }), reload: async () => {}, load: async () => {}, classify: async (i) => i.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })) }, masker: createSecretMasker() }),
      getEventLog: () => ({ log, records: log.readBack().records }), getSafePhrase: () => null,
      paneCalls: { write: () => ({ ok: true }), status: () => null, lastMessage: () => undefined },
      launch: async () => ({ ok: false, reason: 'no panes in this test' }), mintSessionId: () => '00000000-0000-4000-8000-000000000001',
      fencedRoles: new Set(), repos: () => ['AgentCommandCenter'], buildMode: () => buildMode.effectiveMode({ mode: 'steady' }, new Date('2026-12-24T12:00:00Z')),
      sleep: async () => {}, notify: () => {}, onEvent: (e) => { events.push(e.type); if (refuse === e.type) throw new Error('PRIVATE'); }, onNotDelivered: () => {},
      onWorkerQuestion: (e) => onWorkerQuestion(e),
    });
    await c.start();
    // The open ones: a plain list, or since #1198 a list inside the listener's state.
    const open = () => { const q = c.workers.questions(); return Array.isArray(q) ? q : q.questions; };
    const pane = c.workers.openPane('pty7');
    const node = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/bin/node';
    const srv = c.workers.mcpConfig({ nodePath: node, shimPath: path.join(__dirname, 'dispatch-shim.js') }).mcpServers['mako-worker'];
    const env = { PATH: process.env.PATH || '' };
    for (const [k, v] of Object.entries(srv.env)) env[k] = String(v).replace(/\$\{MAKO_DISPATCH_PANE_REF\}/g, pane.env.MAKO_DISPATCH_PANE_REF);
    const client = new Client({ name: 'question-alert-test', version: '1' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: srv.args, env, stderr: 'pipe' }));
      const asking = client.callTool({ name: 'ask', arguments: { question: QUESTION, options: ['app', 'docs'] } });
      assert(await until(() => d.toasts.length === 1) && d.taskbar.waiting() === 1 && events.includes('worker_question'), 'a worker\'s own "ask" shows the toast and the badge, and still reaches onEvent');
      assert(c.workers.answer({ question_id: open()[0].question_id, answer: 'docs' }).ok === true && d.openToasts().length === 0 && d.taskbar.waiting() === 0, 'Blue\'s answer takes them away');
      assert((await asking).structuredContent.answer === 'docs', 'and the worker has it');
      refuse = 'question_answered';
      const third = client.callTool({ name: 'ask', arguments: { question: QUESTION, options: ['a', 'b'] } });
      await until(() => d.taskbar.waiting() === 1);
      c.workers.answer({ question_id: open()[0].question_id, answer: 'a' });
      await third;
      assert(d.toasts.length === 2 && d.openToasts().length === 0 && d.taskbar.waiting() === 0, 'an answer the other listener fails on still takes them away');
      assert(logs.some((l) => /brain tab's side failed \(Error\)/.test(l)), 'and Logs name that failure');
      refuse = 'worker_question';
      const refused = await client.callTool({ name: 'ask', arguments: { question: QUESTION } });
      assert(refused.isError === true && d.toasts.length === 2 && d.taskbar.waiting() === 0, 'a question that could not be shown to Blue is not announced');
      refuse = null;
      onWorkerQuestion = () => { throw new Error('PRIVATE'); };
      const second = client.callTool({ name: 'ask', arguments: { question: QUESTION, options: ['a', 'b'] } });
      assert(await until(() => open().length === 1), 'a listener that throws doesn\'t refuse the question');
      c.workers.answer({ question_id: open()[0].question_id, answer: 'a' });
      assert((await second).structuredContent.answer === 'a' && logs.some((l) => /a worker's question could not be announced/.test(l)) && !logs.join().includes('PRIVATE'), 'it is named in Logs, without its words');
    } finally {
      try { await client.close(); } catch { /* gone */ }
      await c.stop();
    }
  }

  process.stdout.write('main.js\n');
  {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert(/createWorkerQuestionAlert\(\{\s*notifications: paneStatusNotifications, taskbar: needsYouTaskbar, log: \(line\) => tlog\(line, 'error'\),\s*\}\)/.test(src), 'joins it to the one toast and the one badge');
    assert(/createComposerApp\(\{[\s\S]*?\r?\n {2}onWorkerQuestion: \(event\) => workerQuestionAlert\.observe\(event\),[\s\S]*?\r?\n\}\);/.test(src), 'and feeds it the Composer\'s worker questions');
  }
}

main().catch((e) => { failed++; process.stderr.write(`  x FAIL: ${e && e.stack}\n`); }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nworker-question-alert: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
