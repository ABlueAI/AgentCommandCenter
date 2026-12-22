'use strict';

// S81, threat-model item T12 (docs/COMPOSER-THREAT-MODEL.md): planted text tries to answer a red
// permission card without Blue's own click, through a dispatch call, an "ask" answer or an IPC
// message. A synthetic click on the card itself is refused in app/renderer/brain-stage.test.js and,
// in the real app, app/brain-app-integration.test.js; this file covers the other three paths.
//
// The rule under test: the only keys that ever reach a pane waiting on a permission prompt are the
// ones Blue's own click on Deny sends (Esc); approving happens in the pane, by Blue.

const assert = require('node:assert/strict');
const contracts = require('./contracts');
const { createSendPath } = require('./send-path');
const { createAskBroker } = require('./worker-server');
const stage = require('../renderer/brain-stage');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const PERMISSION_LINES = [
  '● Bash(git push origin main)',
  ' Bash command',
  '   git push origin main',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don\'t ask again for git push commands in this project',
  '   3. No, and tell Claude what to do differently (esc)',
];

(async () => {
  await test('[T12] a dispatch call: no Composer tool answers a pane\'s prompt or types keys', () => {
    // The Composer's whole tool list. A new tool fails this test until its author says here why
    // it can't answer a prompt.
    assert.deepEqual([...contracts.TOOL_NAMES].sort(), [
      'interrupt', 'pause_all', 'propose_plan', 'read_receipt', 'read_status', 'send_brief', 'start_pane', 'wait',
    ].sort());
    // interrupt answers only "esc" (T16): on a pane waiting on a permission prompt, that is a Deny,
    // never an approval. pause_all types nothing.
    for (const name of contracts.TOOL_NAMES) {
      assert.doesNotMatch(name, /answer|approve|allow|permission|key|confirm/i, `${name} is not a prompt-answering tool`);
    }
  });

  await test('[T12] a dispatch call: a brief for a pane waiting on Blue is queued, never typed (no Enter, no digit)', async () => {
    const writes = [];
    const adapter = {
      async status() { return { state: 'needs_you' }; },
      async send(id, text) { writes.push(['paste', id, text]); return { pane_id: id, delivery: 'delivered' }; },
    };
    const sp = createSendPath({
      write: (id, data) => { writes.push(['key', id, data]); return { ok: true }; },
      sleep: async () => {}, log: { append: () => ({ ok: true }) }, onNotDelivered: () => {}, isPaused: () => false,
      confirmMs: 1000, pollMs: 250,
    });
    const out = await sp.send(adapter, 'pane-1', '1');
    assert.equal(out.delivery, 'queued_waiting_on_you');
    assert.deepEqual(writes, [], 'nothing reached the pane, so the "1" never answered its prompt');
    assert.equal(await sp.deliverQueued('pane-1', 'needs_you'), null, 'still waiting on Blue: still not typed');
    assert.deepEqual(writes, []);
  });

  await test('[T12] an "ask" answer goes back to the asking worker only, and types nothing into any pane', async () => {
    const events = [];
    const broker = createAskBroker({
      log: { append: () => ({ ok: true }) }, onEvent: (e) => events.push(e), now: () => new Date(0), randomId: () => 'q1',
      setTimer: () => 0, clearTimer: () => {},
    });
    const asked = broker.ask('pane-1', { question: 'Allow the push?', options: ['Yes', 'No'] });
    const card = events.find((e) => e.type === 'worker_question');
    assert.ok(card, 'the question became a card for Blue');
    assert.notEqual(card.kind, 'permission', 'a worker\'s question is never drawn as a permission card');
    // The broker is given no pane write at all (its deps above): its answer can only be the
    // worker's tool result.
    assert.deepEqual(broker.answer('q-q1', 'Yes'), { ok: true, delivered: true });
    assert.deepEqual(await asked, { question_id: 'q-q1', answered: true, answer: 'Yes' });
    assert.equal(Object.keys(broker).some((k) => /write|key|pty|send/i.test(k)), false, `the broker has no way to reach a pane (${Object.keys(broker).join(', ')})`);
  });

  await test('[T12] an IPC message shaping the action: a permission prompt only ever gets Esc, whatever it asks for', () => {
    const prompt = stage.readPrompt(PERMISSION_LINES);
    assert.equal(prompt && prompt.kind, 'permission');
    const task = { id: 't1', state: 'needs', prompt };
    const sig = stage.promptSignature(prompt);
    // Every action and answer id a forged message could name, and a few it couldn't.
    const actions = ['allowOnce', 'deny', 'answer', 'interrupt', 'allow', 'approve', '', undefined, null, 'constructor'];
    const answers = [undefined, '', 'opt-1', 'opt-2', 'opt-3', 'opt-9', '1', 1, 'Yes', '\r', '\u001b[201~1\r'];
    for (const a of actions) {
      for (const id of answers) {
        for (const s of [sig, 'stale', '']) {
          const r = stage.keysForAction(a, task, s, id);
          if (r.ok) {
            assert.equal(r.keys, '\u001b', `${String(a)} / ${String(id)}: the only key a permission prompt gets is Esc (Deny)`);
            assert.equal(a, 'deny', `only Deny sends a key to a permission prompt (got ${String(a)})`);
          }
        }
      }
    }
  });

  process.stdout.write(`\nt12-permission-card: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
