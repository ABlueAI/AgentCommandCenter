'use strict';
// Run: node app/composer/composer-send.test.js
//
// S80 part 2c (b): Send, from the brain tab's message box to the Composer pane (composer-send.js),
// with stand-ins for the pane, the safe phrase and the dispatch core. The real core's
// noteBlueMessage is tested in dispatch-server.test.js; the main.js and preload.js wiring is pinned
// at the end.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createComposerSend, MAX_CHARS, SUBMIT_DELAY_MS } = require('./composer-send');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';

function rig(over = {}) {
  const calls = { writes: [], marks: [], logs: [], checked: [], slept: [] };
  let pane = over.pane === undefined ? 'pty7' : over.pane;
  const phraseAnswer = over.phrase || { ok: true, checked: true };
  const safePhrase = {
    checkOutgoingText: async (t) => {
      calls.checked.push(t);
      if (over.onCheck) await over.onCheck();
      if (phraseAnswer instanceof Error) throw phraseAnswer;
      return phraseAnswer;
    },
  };
  const core = { noteBlueMessage: (id, text) => { calls.marks.push([id, text]); return over.markWhy === undefined ? null : over.markWhy; } };
  const send = createComposerSend({
    paneId: () => pane,
    write: over.write || ((id, data) => { calls.writes.push([id, data]); return true; }),
    sleep: async (ms) => { calls.slept.push(ms); if (over.onSleep) await over.onSleep(); },
    getSafePhrase: over.getSafePhrase || (() => safePhrase),
    core: () => (over.core === undefined ? core : over.core),
    log: (l) => calls.logs.push(l),
    repos: over.repos || (() => ['AgentCommandCenter', 'site.v2']),
  });
  return { send, calls, setPane: (p) => { pane = p; } };
}

test('a plain message is typed as one bracketed paste, then Enter on its own after a gap, then marked as Blue\'s', async () => {
  const { send, calls } = rig();
  const res = await send.send('Plan the vault tidy\nfor today');
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(calls.writes, [['pty7', `${PASTE_START}Plan the vault tidy\nfor today${PASTE_END}`], ['pty7', '\r']]);
  assert.deepEqual(calls.slept, [SUBMIT_DELAY_MS]);
  assert.equal(SUBMIT_DELAY_MS, 300);
  assert.deepEqual(calls.marks, [['pty7', 'Plan the vault tidy\nfor today']]);
});

test('Windows line ends become newlines, so no CR inside the paste presses Enter', async () => {
  const { send, calls } = rig();
  await send.send('one\r\ntwo\rthree');
  assert.equal(calls.writes[0][1], `${PASTE_START}one\ntwo\nthree${PASTE_END}`);
  assert.ok(!calls.writes[0][1].includes('\r'), 'no CR inside the paste');
});

test('the safe phrase is refused, never typed, never marked, never echoed', async () => {
  const { send, calls } = rig({ phrase: { ok: false, code: 'phrase_in_talk_box', reason: 'x' } });
  const res = await send.send('correct horse battery staple');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'phrase_in_talk_box');
  assert.ok(!res.detail.includes('horse'));
  assert.deepEqual(calls.writes, []);
  assert.deepEqual(calls.marks, []);
  assert.ok(calls.logs.every((l) => !l.includes('horse')), 'no log line holds the text');
});

test('the check runs on the text as it will be typed', async () => {
  const { send, calls } = rig();
  await send.send('a\r\nb');
  assert.deepEqual(calls.checked, ['a\nb']);
});

test('a check that fails or throws holds the message', async () => {
  for (const phrase of [{ ok: false, code: 'phrase_check_unavailable', reason: 'the talk-box check failed' }, new Error('boom')]) {
    const { send, calls } = rig({ phrase });
    const res = await send.send('hello');
    assert.equal(res.reason, 'phrase_check_failed');
    assert.deepEqual(calls.writes, []);
  }
});

test('a safe phrase that could not be opened, or is still opening, holds the message', async () => {
  for (const getSafePhrase of [() => { throw Object.assign(new Error('x'), { code: 'SAFE_PHRASE_NOT_OPENED' }); }, () => null]) {
    const { send, calls } = rig({ getSafePhrase });
    const res = await send.send('hello');
    assert.equal(res.reason, 'phrase_check_failed');
    assert.deepEqual(calls.writes, []);
  }
});

test('a check that read only part of the message holds it, with the reason', async () => {
  const { send, calls } = rig({ phrase: { ok: true, checked: false, capped: true, reason: 'only the first 20 lines with the phrase\'s word count were checked' } });
  const res = await send.send('hello');
  assert.equal(res.reason, 'phrase_check_capped');
  assert.match(res.detail, /first 20 lines/);
  assert.deepEqual(calls.writes, []);
});

test('no phrase ever set: the message goes with no notice', async () => {
  const { send, calls } = rig({ phrase: { ok: true, checked: false, state: 'not_set', reason: 'none set' } });
  assert.deepEqual(await send.send('hello'), { ok: true });
  assert.equal(calls.writes.length, 2);
});

test('a phrase that can\'t be compared: the message goes with a notice that the check is off', async () => {
  for (const state of ['missing', 'changed', 'unreadable', 'unavailable']) {
    const { send, calls } = rig({ phrase: { ok: true, checked: false, state, reason: `the phrase is ${state}` } });
    const res = await send.send('hello');
    assert.equal(res.ok, true);
    assert.match(res.notice, /safe-phrase check is off/);
    assert.equal(calls.writes.length, 2);
  }
});

test('empty, too long, a control character or not a string is refused before anything is typed', async () => {
  const cases = [['', 'empty'], ['  \n ', 'empty'], [null, 'empty'], ['x'.repeat(MAX_CHARS + 1), 'too_long'],
    [`a${PASTE_END}b`, 'control_characters'], ['a\u0003b', 'control_characters'], ['a\u009bb', 'control_characters']];
  for (const [text, reason] of cases) {
    const { send, calls } = rig();
    const res = await send.send(text);
    assert.equal(res.reason, reason, String(text).slice(0, 20));
    assert.deepEqual(calls.writes, []);
    assert.deepEqual(calls.checked, []);
  }
  const { send } = rig();
  assert.equal((await send.send('x'.repeat(MAX_CHARS))).ok, true, 'exactly the cap goes');
});

test('the Composer pane off: refused composer_off', async () => {
  const { send, calls } = rig({ pane: null });
  const res = await send.send('hello');
  assert.equal(res.reason, 'composer_off');
  assert.deepEqual(calls.writes, []);
});

test('a pane that restarted during the check gets nothing', async () => {
  let r;
  const box = rig({ onCheck: () => r.setPane('pty9') });
  r = box;
  const res = await box.send.send('hello');
  assert.equal(res.reason, 'pane_changed');
  assert.deepEqual(box.calls.writes, []);
  assert.deepEqual(box.calls.marks, []);
});

test('one send at a time', async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const { send, calls } = rig({ phrase: { ok: true, checked: true }, onCheck: () => gate });
  const first = send.send('one');
  const second = await send.send('two');
  assert.equal(second.reason, 'busy');
  release();
  assert.equal((await first).ok, true);
  assert.equal((await send.send('three')).ok, true, 'free again once the first ends');
  assert.equal(calls.writes.length, 4);
});

test('a second send while the first waits in the gap before Enter is refused busy, and nothing of it is typed', async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const { send, calls } = rig({ onSleep: () => gate });
  const first = send.send('one');
  for (let i = 0; i < 20 && calls.slept.length === 0; i++) await Promise.resolve();
  assert.equal(calls.slept.length, 1, 'the first send is in its gap');
  assert.equal((await send.send('two')).reason, 'busy');
  assert.deepEqual(calls.writes, [['pty7', `${PASTE_START}one${PASTE_END}`]], 'only the first paste, no Enter yet');
  release();
  assert.equal((await first).ok, true);
  assert.deepEqual(calls.writes.map((w) => w[1]).filter((x) => x === '\r').length, 1, 'exactly one Enter');
});

test('a refusal frees Send for the next message', async () => {
  let n = 0;
  const sp = { checkOutgoingText: async () => ({ ok: true, checked: true }) };
  const { send } = rig({ getSafePhrase: () => { if (++n === 1) throw Object.assign(new Error('x'), { code: 'SAFE_PHRASE_NOT_OPENED' }); return sp; } });
  assert.equal((await send.send('one')).reason, 'phrase_check_failed');
  assert.equal((await send.send('two')).ok, true, 'not left busy after a refusal');
});

test('an answer from the check that names no known state holds the message', async () => {
  for (const phrase of [{ ok: true }, { ok: true, checked: false, state: 'weird' }]) {
    const { send, calls } = rig({ phrase });
    const res = await send.send('hello');
    assert.equal(res.reason, 'phrase_check_failed');
    assert.match(res.detail, /unexpected answer/);
    assert.deepEqual(calls.writes, []);
  }
});

test('after Enter failed, nothing more goes into that pane until it restarts, so two messages never go as one', async () => {
  let enterFails = true;
  const writes = [];
  const box = rig({ write: (id, data) => { if (data === '\r' && enterFails) throw Object.assign(new Error('x'), { code: 'EPIPE' }); writes.push([id, data]); return true; } });
  const res = await box.send.send('one');
  assert.equal(res.reason, 'enter_failed');
  assert.match(res.detail, /restart the Composer pane/);
  assert.doesNotMatch(res.detail, /open the pane/, 'no step Blue cannot take');
  enterFails = false;
  const held = await box.send.send('two');
  assert.equal(held.reason, 'leftover_text');
  assert.equal(writes.length, 1, 'nothing more typed after the first paste');
  box.setPane('pty9');
  assert.equal((await box.send.send('three')).ok, true, 'a restarted pane takes messages again');
  assert.deepEqual(writes.slice(1), [['pty9', `${PASTE_START}three${PASTE_END}`], ['pty9', '\r']]);
});

test('a write that fails or finds the pane gone is refused, and the words are not marked as Blue\'s', async () => {
  for (const write of [() => false, () => { throw Object.assign(new Error('x'), { code: 'EPIPE' }); }]) {
    const { send, calls } = rig({ write });
    const res = await send.send('hello');
    assert.equal(res.reason, 'write_failed');
    assert.deepEqual(calls.marks, [], 'no write, no mark: words the Composer never got are never recorded as Blue\'s');
  }
});

test('Enter that fails, or a pane that restarted during the gap, is refused enter_failed and not marked', async () => {
  let n = 0;
  const cases = [
    { write: () => (++n % 2 === 1) },
    { write: (id, data) => { if (data === '\r') throw Object.assign(new Error('x'), { code: 'EPIPE' }); return true; } },
  ];
  for (const over of cases) {
    n = 0;
    const { send, calls } = rig(over);
    const res = await send.send('hello');
    assert.equal(res.reason, 'enter_failed');
    assert.match(res.detail, /Enter could not be pressed/);
    assert.deepEqual(calls.marks, []);
  }
  let r;
  const box = rig({ onSleep: () => r.setPane('pty9') });
  r = box;
  const res = await box.send.send('hello');
  assert.equal(res.reason, 'enter_failed');
  assert.equal(box.calls.writes.length, 1, 'no Enter into a new pane that never got the paste');
  assert.deepEqual(box.calls.marks, []);
});

test('a mark that fails is said: sent, but not marked as yours', async () => {
  for (const over of [{ markWhy: 'the event log is not open' }, { core: null }, { core: { noteBlueMessage: () => { throw new Error('bad'); } } }]) {
    const { send, calls } = rig(over);
    const res = await send.send('hello');
    assert.equal(res.ok, true);
    assert.match(res.notice, /not marked as yours/);
    assert.equal(calls.writes.length, 2);
    assert.ok(calls.logs.some((l) => /not marked as his/.test(l)));
  }
});

test('picks reach the pane and the record as one line under Blue\'s words', async () => {
  const { send, calls } = rig();
  assert.deepEqual(await send.send('Fix the menu', { repo: 'site.v2', tier: '2', model: 'opus-5.5' }), { ok: true });
  const full = 'Fix the menu\n\nMy picks for this message: repo site.v2; tier 2 (waits for my "start"), unless the work needs a higher one; model Opus 5.5 (opus-5.5).';
  assert.equal(calls.writes[0][1], `${PASTE_START}${full}${PASTE_END}`);
  assert.deepEqual(calls.marks, [['pty7', full]]);
});

test('all on auto, or no picks: the words go as typed', async () => {
  for (const picks of [undefined, null, {}, { repo: 'auto', tier: 'auto', model: 'auto' }]) {
    const { send, calls } = rig({ repos: () => { throw new Error('not read'); } });
    assert.deepEqual(await send.send('hello', picks), { ok: true });
    assert.deepEqual(calls.marks, [['pty7', 'hello']]);
  }
});

test('the safe-phrase check reads Blue\'s words alone, so picks can\'t hide a phrase typed over two lines', async () => {
  const { send, calls } = rig();
  await send.send('correct horse\nbattery staple', { tier: '3' });
  assert.deepEqual(calls.checked, ['correct horse\nbattery staple']);
});

test('a pick Mako does not have is refused by name, before anything is checked or typed', async () => {
  const cases = [[{ repo: 'gone' }, /not on the rail/], [{ repo: `x${PASTE_END}` }, /not on the rail/], [{ tier: '4' }, /tier/], [{ tier: 'constructor' }, /tier/],
    [{ model: 'haiku-5.5' }, /model rule/], [{ model: 'toString' }, /model rule/], [{ tier: 2 }, /tier/], [{ effort: 'max' }, /picks/], ['repo', /picks/], [[], /picks/]];
  for (const [picks, re] of cases) {
    const { send, calls } = rig();
    const res = await send.send('hello', picks);
    assert.equal(res.reason, 'bad_pick', JSON.stringify(picks));
    assert.match(res.detail, re);
    assert.deepEqual([calls.writes, calls.checked, calls.marks], [[], [], []]);
  }
  const res = await rig({ repos: () => { throw new Error('x'); } }).send.send('hello', { repo: 'site.v2' });
  assert.match(res.detail, /list of repositories could not be read/);
});

test('the picks\' line counts toward the cap', async () => {
  const { send, calls } = rig();
  const res = await send.send('x'.repeat(MAX_CHARS), { tier: '1' });
  assert.equal(res.reason, 'too_long');
  assert.match(res.detail, /picks count too/);
  assert.deepEqual(calls.writes, []);
});

test('missing deps throw at build', () => {
  assert.throws(() => createComposerSend({}), /paneId is required/);
});

test('main.js: Send is a sender-checked IPC call, typed only through the host, only into a running pane', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(main, /\nhandleTrustedIpc\('composer-send', \(text, picks\) => composerSend\.send\(text, picks\)\);\n/);
  assert.match(main, /\nhandleTrustedIpc\('composer-pane-status', \(\) => \(\{ state: composerPane\.status\(\)\.state \}\)\);\n/);
  assert.match(main, /st\.state === 'running' \? st\.paneId : null/);
  assert.match(main, /write: composerPaneHost\.write, sleep: /);
  assert.match(main, /core: \(\) => composerApp\.core\(\), log: \(line\) => tlog\(line, 'error'\), repos: railRepoNames,/);
  const host = fs.readFileSync(path.join(__dirname, 'composer-pane-host.js'), 'utf8');
  assert.equal((host.match(/\.write\(/g) || []).length, 1, 'the host has one write site, its write()');
  assert.ok(!/ipcMain\.(handle|on)\('composer-send'/.test(main), 'never an unchecked handler');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /composerSend: \(text, picks\) => ipcRenderer\.invoke\('composer-send', typeof text === 'string' \? text : '', picks\),/);
  assert.match(preload, /composerPaneStatus: \(\) => ipcRenderer\.invoke\('composer-pane-status'\),/);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { failed += 1; process.stdout.write(`  x FAIL: ${name}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}\n`); }
  }
  process.stdout.write(`\ncomposer-send: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
