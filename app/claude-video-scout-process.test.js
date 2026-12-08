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
after(() => process.stdout.write(`claude-video-scout-process: ${passed} passed, ${failed} failed\n`));
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

function fixture(platform = 'win32', pid = 1234) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: Object.assign(new EventEmitter(), { end() {} }),
    kill(signal) { kills.push(signal); },
  });
  const kills = [];
  const launches = [];
  const stubHelpers = {
    spawn(...args) { launches.push(args); return child; },
  };
  const filename = require.resolve('./claude-video-scout');
  const localRequire = require('node:module').createRequire(filename);
  const module = { exports: {} };
  let processKillError;
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    module, Buffer, clearTimeout, setTimeout,
    process: {
      platform,
      kill(pid, signal) {
        kills.push([pid, signal]);
        if (processKillError) throw processKillError;
      },
    },
    require: (name) => name === './helper-programs' ? stubHelpers : localRequire(name),
  }, { filename });
  return {
    child, kills, launches,
    runProcess: module.exports.runProcess,
    failProcessKill(error) { processKillError = error; },
  };
}

test('an already-aborted run does not start a child', async () => {
  const { runProcess, launches } = fixture();
  const result = await runProcess('unused', [], { signal: AbortSignal.abort() });
  assert.equal(result.stopped, 'cancelled');
  assert.deepEqual(launches, []);
});

test('Windows cancellation waits for tree termination and tries the direct child once', async () => {
  const { runProcess, child, kills } = fixture();
  const controller = new AbortController();
  let completeTreeKill;
  const running = runProcess('fixture.exe', ['argument'], {
    signal: controller.signal, timeoutMs: 10000,
    killTree(pid, done) {
      assert.equal(pid, child.pid);
      assert.equal(completeTreeKill, undefined);
      completeTreeKill = done;
    },
  });
  controller.abort();
  child.emit('close', null);
  let resolved = false;
  running.then(() => { resolved = true; });
  await Promise.resolve();
  assert.equal(resolved, false);
  assert.deepEqual(kills, []);
  completeTreeKill();
  assert.equal((await running).stopped, 'cancelled');
  assert.deepEqual(kills, ['SIGKILL']);
});

for (const reason of ['cancel', 'timeout']) {
  test('Windows never kills the tree of a child that has already exited (' + reason + ', #270)', async (context) => {
    // Before the fixture, so the module under test is handed the mocked setTimeout.
    if (reason === 'timeout') context.mock.timers.enable({ apis: ['setTimeout'] });
    const { runProcess, child, kills } = fixture();
    const controller = new AbortController();
    const running = runProcess('fixture.exe', [], {
      signal: controller.signal, timeoutMs: 10,
      killTree: () => assert.fail('An exited child\'s PID may belong to another process'),
    });
    // 'exit' arrives before 'close' while a descendant still holds the pipes.
    child.emit('exit', 0, null);
    if (reason === 'timeout') context.mock.timers.tick(10);
    else controller.abort();
    child.emit('close', 0);
    const result = await running;
    assert.equal(result.stopped, reason === 'timeout' ? 'timed out' : 'cancelled');
    assert.deepEqual(kills, []);
  });
}

test('the process-group kill still runs off Windows after the leader exits (#270)', async () => {
  const { runProcess, child, kills } = fixture('linux');
  const controller = new AbortController();
  const running = runProcess('fixture', [], { signal: controller.signal, timeoutMs: 10000 });
  child.emit('exit', 0, null);
  controller.abort();
  child.emit('close', 0);
  assert.equal((await running).stopped, 'cancelled');
  assert.deepEqual(kills, [[-child.pid, 'SIGKILL']]);
});

test('cancelling a child without a PID never attempts termination', async () => {
  const { runProcess, child, kills } = fixture('win32', null);
  const controller = new AbortController();
  const failure = Object.assign(new Error('fixture start failed'), { code: 'ENOENT' });
  const running = runProcess('fixture.exe', [], {
    signal: controller.signal, timeoutMs: 10000,
    killTree: () => assert.fail('A child without a PID has no process tree'),
  });
  child.emit('error', failure);
  controller.abort();
  child.emit('close', -1);
  const result = await running;
  assert.equal(result.error, failure);
  assert.equal(result.stopped, 'cancelled');
  assert.deepEqual(kills, []);
});

for (const code of ['ESRCH', 'EPERM']) {
  test('process-group kill handles ' + code, async () => {
    const { runProcess, child, kills, failProcessKill } = fixture('linux');
    const error = Object.assign(new Error('fixture termination failed'), { code });
    failProcessKill(error);
    const controller = new AbortController();
    const running = runProcess('fixture', [], { signal: controller.signal, timeoutMs: 10000 });
    controller.abort();
    child.emit('close', null);
    const result = await running;
    assert.equal(result.stopped, 'cancelled');
    assert.equal(result.error, code === 'ESRCH' ? undefined : error);
    assert.deepEqual(kills, [[-child.pid, 'SIGKILL']]);
  });
}

for (const code of [0, 1]) {
  test('stdin failure is reported only for a nominally successful child, exit ' + code, async () => {
    const { runProcess, child } = fixture();
    const running = runProcess('fixture.exe', [], {
      signal: new AbortController().signal, input: 'fixture', timeoutMs: 10000,
    });
    const error = new Error('fixture stdin failed');
    child.stdin.emit('error', error);
    child.emit('close', code);
    const result = await running;
    assert.equal(result.code, code);
    assert.equal(result.error, code === 0 ? error : undefined);
  });
}
