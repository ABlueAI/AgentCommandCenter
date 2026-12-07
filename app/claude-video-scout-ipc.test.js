'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createClaudeVideoScoutIpc } = require('./claude-video-scout-ipc');

const request = { id: 'pty1', url: 'https://example.invalid/video' };

function fixture(analyze) {
  const logs = [];
  const events = [];
  const sender = { sender: { send: (channel, payload) => events.push({ channel, ...payload }) } };
  const ipc = createClaudeVideoScoutIpc({
    trustedSenderGate: { assess: (event) => ({ ok: event === sender, reason: 'fixture-sender' }) },
    validateVideoUrl: (url) => url,
    analyze,
    log: (message) => logs.push(message),
    logCause: () => assert.fail('An expected refusal reported an unexpected cause'),
  });
  return { ipc, sender, logs, events };
}

for (const [phase, analyze, message] of [
  ['transcript', ({ transcribe }) => transcribe(Buffer.alloc(2), { durationSeconds: 1 }),
    'Local Whisper transcription timed out.'],
  ['estimate', ({ confirm }) => confirm('fixture estimate'),
    'No answer to the estimate within 30 minutes. Nothing was sent to Claude.'],
]) {
  test(phase + ' timeout logs a refusal, invalidates the reply, and releases the run', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ipc, sender, logs, events } = fixture(analyze);
    t.after(() => ipc.shutdown());
    const running = ipc.run(sender, request);
    await Promise.resolve();
    assert.equal(events[0].channel, 'claude-video-scout-event');
    const reply = phase === 'transcript'
      ? () => ipc.transcript(sender, { ...events[0], text: 'fixture transcript' })
      : () => ipc.confirm(sender, { ...events[0], proceed: true });
    t.mock.timers.tick(30 * 60 * 1000);
    assert.deepEqual(await running, { ok: false, error: message });
    assert.deepEqual(logs, [message]);
    assert.equal(reply().ok, false);
    assert.equal(ipc.shutdown(), null);

    const next = ipc.run(sender, request);
    await Promise.resolve();
    assert.notEqual(events[1].token, events[0].token);
    assert.equal(reply().ok, false);
    ipc.cancel(sender, request.id);
    assert.equal((await next).error, 'Claude Video Scout was cancelled.');
    assert.deepEqual(logs, [message]);
  });
}

test('cancellation before the analyzer microtask keeps renderer requests from being sent', async () => {
  const { ipc, sender, events, logs } = fixture(({ confirm }) => confirm('fixture estimate'));
  const running = ipc.run(sender, request);
  ipc.cancel(sender, request.id);
  assert.deepEqual(await running, { ok: false, error: 'Claude Video Scout was cancelled.' });
  assert.deepEqual(events, []);
  assert.deepEqual(logs, []);
});

test('an array with named properties is refused before analysis', () => {
  const { ipc, sender, events } = fixture(() => assert.fail('Analysis started for an array'));
  const malformed = Object.assign([], request);
  assert.deepEqual(ipc.run(sender, malformed), {
    ok: false, error: 'Invalid launch request for Claude Video Scout.',
  });
  assert.deepEqual(events, []);
});
