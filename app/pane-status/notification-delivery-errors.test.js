'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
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
after(() => process.stdout.write(`notification-delivery-errors: ${passed} passed, ${failed} failed\n`));
const { createPaneStatusNotifications } = require('./pane-status-notifications');

for (const phase of ['support', 'constructor', 'show']) {
  test('notification delivery failure is visible during ' + phase, () => {
    const logs = [];
    const toasts = [];
    class Notification extends EventEmitter {
      static isSupported() {
        if (phase === 'support') throw new Error('fixture support failed');
        return true;
      }

      constructor() {
        super();
        if (phase === 'constructor') throw new Error('fixture constructor failed');
        this.closed = 0;
        toasts.push(this);
      }

      show() { throw new Error('fixture show failed'); }
      close() { this.closed++; }
    }
    const observer = createPaneStatusNotifications({
      Notification, platform: 'win32',
      getWindow: () => assert.fail('A failed notification must not focus the window'),
      log: (line) => logs.push(line),
    });
    observer.observe({ paneId: 'pty1', state: 'attention' });
    if (phase === 'show') {
      assert.equal(toasts.length, 1);
      assert.equal(toasts[0].closed, 1);
      toasts[0].emit('click');
    } else {
      assert.deepEqual(toasts, []);
    }
    assert.deepEqual(logs, ['[pane-notifications] delivery failed; check Windows notification settings']);
    observer.dispose();
    if (phase === 'show') assert.equal(toasts[0].closed, 1);
  });
}
