'use strict';
// Run: node app/claude-switch-check.test.js. Issue #1156 part 1 (row S96): the version check for every
// Claude pane but the apps pane. How main.js uses it: pty-start-authority-main.test.js, "#1156".

const { test: nodeTest, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MIN_PANE_VERSION, REASON, KEEP_MS, createClaudeSwitchCheck, judge, unread } = require('./claude-switch-check');
const { MIN_CLAUDE_VERSION, compareVersions } = require('./connector-launch');

let passed = 0;
let failed = 0;
function test(name, run) {
  nodeTest(name, async () => {
    try { await run(); passed++; }
    catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`claude-switch-check: ${passed} passed, ${failed} failed\n`));

const line = (v) => `${v} (Claude Code)`;
function rig({ executable = 'C:\\made-up\\claude.exe', version = '2.1.358' } = {}) {
  const r = { reads: 0, stamp: 'a', at: 1000, answer: () => ({ ok: true, raw: line(version), executable }) };
  r.check = createClaudeSwitchCheck({
    readVersion: async () => { r.reads += 1; return r.answer(); },
    stampFile: () => { if (r.stamp === null) throw new Error('gone'); return r.stamp; },
    now: () => r.at,
  });
  return r;
}

test('the limit: 2.1.290 and later pass, older and unreadable versions refuse with what to do', () => {
  assert.equal(MIN_PANE_VERSION, '2.1.290');
  assert.ok(compareVersions(MIN_PANE_VERSION, MIN_CLAUDE_VERSION) < 0, "below the apps pane's own limit, so no working pane is blocked for that");
  for (const v of ['2.1.290', '2.1.346', '2.1.358', '2.2.0', '3.0.0']) assert.deepEqual(judge(line(v)), { ok: true, version: v });
  for (const v of ['2.1.289', '2.1.63', '2.0.999', '1.9.999']) {
    const r = judge(line(v));
    assert.equal(r.reason, REASON.TOO_OLD, v);
    assert.ok(r.message.startsWith(`Claude Code ${v} is older than 2.1.290,`) && r.message.includes('"claude update"'), r.message);
  }
  for (const raw of ['', 'made up', '2.1.358-beta (Claude Code)', '2.1.358.1', `${line('2.1.358')} extra`, null, undefined, 5]) {
    assert.equal(judge(raw).reason, REASON.UNREAD, String(raw));
  }
});

test('Claude Video Scout and the Composer pane say their own words, with the same limit', () => {
  const words = { closed: 'Made up: nothing started.', again: 'try the made-up thing again' };
  assert.deepEqual(judge(line(MIN_PANE_VERSION), words), { ok: true, version: MIN_PANE_VERSION });
  for (const r of [judge(line('2.1.289'), words), judge('made up', words), unread('it took too long', words)]) {
    assert.equal(r.ok, false);
    assert.ok(r.message.includes(words.closed) && r.message.endsWith(`then ${words.again}.`), r.message);
    assert.ok(!r.message.includes('pane'), r.message);
  }
});

test('before any reading the answer is no', () => {
  const v = rig().check.verdict();
  assert.equal(v.ok, false);
  assert.equal(v.reason, REASON.UNREAD);
});

test('a good reading is kept while the program is the same file, and read again when it changes', async () => {
  const r = rig();
  await r.check.refresh();
  assert.deepEqual(r.check.verdict(), { ok: true, version: '2.1.358' });
  r.at += KEEP_MS - 1;
  assert.equal(r.check.refresh(), null);
  r.stamp = 'b';
  r.answer = () => ({ ok: true, raw: line('2.1.200'), executable: 'C:\\made-up\\claude.exe' });
  await r.check.refresh();
  assert.equal(r.check.verdict().reason, REASON.TOO_OLD);
  assert.equal(r.reads, 2);
});

test('a program that is gone is read again', async () => {
  const r = rig();
  await r.check.refresh();
  r.stamp = null;
  assert.notEqual(r.check.refresh(), null);
});

test('a good reading ends after a while: another program can come first while the old file stays the same', async () => {
  for (const executable of ['C:\\made-up\\claude.exe', 'C:\\made-up\\npm\\claude.cmd']) {
    const r = rig({ executable });
    await r.check.refresh();
    r.at += KEEP_MS;
    r.answer = () => ({ ok: true, raw: line('2.1.100'), executable: 'C:\\made-up\\older\\claude.exe' });
    await r.check.refresh();
    assert.equal(r.check.verdict().reason, REASON.TOO_OLD, executable);
  }
});

test('while a new reading runs, the old yes no longer counts', async () => {
  const r = rig();
  await r.check.refresh();
  r.stamp = 'b';
  const reading = r.check.refresh();
  assert.equal(r.check.verdict().ok, false);
  await reading;
  assert.equal(r.check.verdict().ok, true);
});

test('a program whose file can\'t be looked at is good for this pane and read again for the next', async () => {
  for (const [stamp, executable] of [[null, 'C:\\made-up\\claude.exe'], ['a', null]]) {
    const r = rig({ executable });
    r.stamp = stamp;
    await r.check.refresh();
    assert.equal(r.check.verdict().ok, true);
    await r.check.refresh();
    assert.equal(r.reads, 2);
  }
});

test('a refusal is never kept: the next pane reads again', async () => {
  const r = rig();
  const good = r.answer;
  for (const bad of [
    () => { throw new Error('made up'); },
    () => null,
    () => ({ ok: false, raw: null, reason: 'provider-not-found' }),
    () => ({ ok: true, raw: line('2.1.100'), executable: 'C:\\made-up\\claude.exe' }),
  ]) {
    r.answer = bad;
    await r.check.refresh();
    assert.equal(r.check.verdict().ok, false);
    r.answer = good;
    await r.check.refresh();
    assert.equal(r.check.verdict().ok, true);
    r.stamp += 'x';
  }
});

test('the message names a known reason and never an unexpected text', async () => {
  const r = rig();
  r.answer = () => ({ ok: false, raw: null, reason: 'provider-not-found' });
  await r.check.refresh();
  assert.match(r.check.verdict().message, /\(provider-not-found\).*Install Claude Code/);
  r.answer = () => ({ ok: false, raw: null, reason: 'provider-unresolved' });
  await r.check.refresh();
  assert.match(r.check.verdict().message, /your PowerShell profile makes claude a function or an alias/i);
  r.answer = () => ({ ok: false, raw: null, reason: 'version-probe-timeout' });
  await r.check.refresh();
  assert.match(r.check.verdict().message, /longer than 15 seconds/);
  r.answer = () => { throw new TypeError('C:\\made-up\\secret'); };
  await r.check.refresh();
  assert.match(r.check.verdict().message, /\(the check failed: TypeError\).*claude --version/);
  r.answer = () => ({ ok: false, raw: null, reason: 'C:\\made-up\\secret' });
  await r.check.refresh();
  assert.match(r.check.verdict().message, /\(the check failed\)/);
});

test('panes opened together share one reading', async () => {
  const r = rig();
  const [a, b] = [r.check.refresh(), r.check.refresh()];
  assert.equal(a, b);
  await a;
  assert.equal(r.reads, 1);
});

test('main.js asks for the verdict wherever it switches apps off, and reads the version as the pane finds it', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const body = main.slice(main.indexOf('function appsOffDefinition('), main.indexOf('// Resolve a launch spec to the command'));
  assert.ok(body.indexOf('claudeSwitches.verdict()') > 0 && body.indexOf('claudeSwitches.verdict()') < body.indexOf('appsOffLaunch('));
  assert.match(main, /createClaudeSwitchCheck\(\{\n\s*readVersion: \(\) => paneStatusVersionMod\.createClaudeVersionResolver\(/);
});
