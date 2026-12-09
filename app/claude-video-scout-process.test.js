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
    stdout: Object.assign(new EventEmitter(), { destroy() { destroyed.push('stdout'); } }),
    stderr: Object.assign(new EventEmitter(), { destroy() { destroyed.push('stderr'); } }),
    stdin: Object.assign(new EventEmitter(), { end() {} }),
    kill(signal) { kills.push(signal); },
  });
  const kills = [];
  const destroyed = [];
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
    child, kills, launches, destroyed,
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
  const { runProcess, child, kills, destroyed } = fixture();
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
  assert.deepEqual(destroyed, [], 'a live child is killed, and its pipes are left to close');
});

test('Windows output cap after the helper exited drops the pipes too (#494)', async () => {
  const { runProcess, child, kills, destroyed } = fixture();
  const lines = [];
  const running = runProcess('fixture.exe', [], {
    signal: new AbortController().signal, timeoutMs: 10000, log: (line) => lines.push(line),
    killTree: () => assert.fail('An exited child\'s PID may belong to another process'),
  });
  child.emit('exit', 0, null);
  child.stdout.emit('data', Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.deepEqual(destroyed, ['stdout', 'stderr']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^fixture\.exe was stopped \(produced too much output\) after it had exited/);
  child.emit('close', 0);
  assert.equal((await running).stopped, 'produced too much output');
  assert.deepEqual(kills, []);
});

for (const reason of ['cancel', 'timeout']) {
  test('Windows never kills the tree of a child that has already exited (' + reason + ', #270)', async (context) => {
    // Before the fixture, so the module under test is handed the mocked setTimeout.
    if (reason === 'timeout') context.mock.timers.enable({ apis: ['setTimeout'] });
    const { runProcess, child, kills, destroyed } = fixture();
    const controller = new AbortController();
    const lines = [];
    const running = runProcess('fixture.exe', [], {
      signal: controller.signal, timeoutMs: 10, log: (line) => lines.push(line),
      killTree: () => assert.fail('An exited child\'s PID may belong to another process'),
    });
    // 'exit' arrives before 'close' while a descendant still holds the pipes.
    child.emit('exit', 0, null);
    if (reason === 'timeout') context.mock.timers.tick(10);
    else controller.abort();
    // Our ends of the pipes are dropped so 'close' can fire while a descendant holds them (#494).
    assert.deepEqual(destroyed, ['stdout', 'stderr']);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^fixture\.exe was stopped \((cancelled|timed out)\) after it had exited, so its process tree was not killed/);
    child.emit('close', 0);
    const result = await running;
    assert.equal(result.stopped, reason === 'timeout' ? 'timed out' : 'cancelled');
    assert.deepEqual(kills, []);
  });
}

// #521: a stop before exit kills the tree, but taskkill /T can miss a descendant, which then holds
// the pipes and keeps 'close' from firing. Once the killed helper has exited, 'close' gets a short
// grace; after it the pipes are dropped and the log says a child process may still be running.
for (const order of ['exit after the kill', 'exit before the kill finishes']) {
  test('Windows stop before exit: a descendant taskkill missed no longer holds the run (' + order + ', #521)', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const { runProcess, child, kills, destroyed } = fixture();
    const controller = new AbortController();
    const lines = [];
    let completeTreeKill;
    const running = runProcess('fixture.exe', [], {
      signal: controller.signal, timeoutMs: 100000, log: (line) => lines.push(line), // default CLOSE_GRACE_MS (2000)
      killTree(pid, done) { completeTreeKill = done; },
    });
    controller.abort();
    if (order === 'exit after the kill') { completeTreeKill(); child.emit('exit', null, 'SIGKILL'); }
    else { child.emit('exit', null, 'SIGKILL'); completeTreeKill(); }
    assert.deepEqual(kills, ['SIGKILL'], 'the live helper is killed (tree, then the helper itself)');
    context.mock.timers.tick(1999);
    assert.deepEqual(destroyed, [], 'within the grace the pipes are left to close');
    assert.deepEqual(lines, []);
    context.mock.timers.tick(1);
    assert.deepEqual(destroyed, ['stdout', 'stderr'], 'after the grace our ends of the pipes are dropped');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^fixture\.exe was stopped \(cancelled\) and Mako tried to kill its process tree, but a child process it started still held its output 2 s after it had exited and the kill had finished/);
    assert.match(lines[0], /temporary folder/);
    child.emit('close', null);
    assert.equal((await running).stopped, 'cancelled');
  });
}

test('Windows stop before exit: a timeout names its reason in the grace line (#521)', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { runProcess, child, destroyed } = fixture();
  const lines = [];
  const running = runProcess('fixture.exe', [], {
    signal: new AbortController().signal, timeoutMs: 10, closeGraceMs: 2000, log: (line) => lines.push(line),
    killTree(pid, done) { done(); },
  });
  context.mock.timers.tick(10);
  child.emit('exit', null, 'SIGKILL');
  context.mock.timers.tick(2000);
  assert.deepEqual(destroyed, ['stdout', 'stderr']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^fixture\.exe was stopped \(timed out\) and Mako tried to kill its process tree/);
  child.emit('close', null);
  assert.equal((await running).stopped, 'timed out');
});

test('Windows stop before exit: a close within the grace drops nothing and logs nothing (#521)', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { runProcess, child, destroyed } = fixture();
  const lines = [];
  const running = runProcess('fixture.exe', [], {
    signal: new AbortController().signal, timeoutMs: 10, closeGraceMs: 2000, log: (line) => lines.push(line),
    killTree(pid, done) { done(); },
  });
  context.mock.timers.tick(10);
  child.emit('exit', null, 'SIGKILL');
  context.mock.timers.tick(500);
  child.emit('close', null);
  context.mock.timers.tick(5000);
  assert.equal((await running).stopped, 'timed out');
  assert.deepEqual(destroyed, []);
  assert.deepEqual(lines, [], 'a close in time is the normal case: no warning');
});

test('Windows: a helper that exits on its own, unstopped, gets no grace (#521)', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { runProcess, child, destroyed } = fixture();
  const lines = [];
  const running = runProcess('fixture.exe', [], {
    signal: new AbortController().signal, timeoutMs: 100000, closeGraceMs: 2000, log: (line) => lines.push(line),
    killTree: () => assert.fail('nothing was stopped'),
  });
  child.emit('exit', 0, null);
  context.mock.timers.tick(5000);
  assert.deepEqual(destroyed, [], 'an unstopped run waits for its output, however long a descendant holds it');
  child.emit('close', 0);
  const result = await running;
  assert.equal(result.stopped, undefined);
  assert.deepEqual(lines, []);
});

test('off Windows a stop before exit gets no grace: the group kill reaches descendants (#521)', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { runProcess, child, destroyed } = fixture('linux');
  const controller = new AbortController();
  const running = runProcess('fixture', [], { signal: controller.signal, timeoutMs: 100000, closeGraceMs: 2000 });
  controller.abort();
  child.emit('exit', null, 'SIGKILL');
  context.mock.timers.tick(5000);
  assert.deepEqual(destroyed, []);
  child.emit('close', null);
  assert.equal((await running).stopped, 'cancelled');
});

test('the process-group kill still runs off Windows after the leader exits (#270)', async () => {
  const { runProcess, child, kills, destroyed } = fixture('linux');
  const controller = new AbortController();
  const running = runProcess('fixture', [], { signal: controller.signal, timeoutMs: 10000 });
  child.emit('exit', 0, null);
  controller.abort();
  child.emit('close', 0);
  assert.equal((await running).stopped, 'cancelled');
  assert.deepEqual(kills, [[-child.pid, 'SIGKILL']]);
  assert.deepEqual(destroyed, [], 'off Windows the group kill reaches descendants, so the pipes are left to close');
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
