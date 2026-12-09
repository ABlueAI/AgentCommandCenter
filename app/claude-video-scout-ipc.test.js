'use strict';

const assert = require('node:assert/strict');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
// A skipped case never runs its body, so it counts as neither passed nor failed.
let passed = 0;
let failed = 0;
function test(name, options, run) {
  if (typeof options === 'function') { run = options; options = {}; }
  runTest(name, options, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`claude-video-scout-ipc: ${passed} passed, ${failed} failed\n`));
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

test('the analyzer gets main\'s log, so a helper stop after exit reaches the Logs tab (#494)', async () => {
  let given;
  const { ipc, sender, logs } = fixture(async (args) => { given = args.log; args.log('fixture line'); return 'report'; });
  assert.equal((await ipc.run(sender, request)).ok, true);
  assert.equal(typeof given, 'function');
  assert.deepEqual(logs, ['fixture line']);
});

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
