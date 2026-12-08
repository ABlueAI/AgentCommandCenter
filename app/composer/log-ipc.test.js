'use strict';
// Run: node app/composer/log-ipc.test.js
// S81: the `composer-log-read` channel the brain tab draws its conversation from. Trusted sender
// first; read-only; the newest TAIL_BYTES of the log only; a partial first line dropped without
// being counted as a problem; unreadable lines counted; a refusal named and logged once per reason;
// a re-read only when the file changed. Also pins the main.js and preload wiring.

const fs = require('fs');
const path = require('path');
const { createComposerLogIpc, TAIL_BYTES, MAX_RECORDS, REASON } = require('./log-ipc');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const FILE = 'C:\\Users\\blue\\AppData\\Roaming\\mako\\composer\\event-log.jsonl';
const T0 = Date.parse('2026-12-08T12:00:00Z');
const rec = (seq, text) => JSON.stringify({ v: 1, seq, at: new Date(T0 + seq * 1000).toISOString(), kind: 'message', from: seq % 2 ? 'blue' : 'composer', text });
const logText = (n, from = 1) => Array.from({ length: n }, (_, i) => rec(from + i, `message ${from + i}`)).join('\n') + '\n';

function make({ trusted = true, target = { file: FILE }, text = logText(3), statErr, readErr, mtimeMs = 1 } = {}) {
  const logs = [];
  const calls = { stat: 0, read: [] };
  const state = { text, mtimeMs };
  const ipc = createComposerLogIpc({
    assessSender: () => (trusted ? { ok: true } : { ok: false, reason: 'untrusted-sender' }),
    getLogFile: () => target,
    statFile: (p) => {
      calls.stat += 1;
      assert(p === FILE, 'stats the main-owned log path');
      if (statErr) throw statErr;
      return { size: Buffer.byteLength(state.text, 'utf8'), mtimeMs: state.mtimeMs };
    },
    readTail: (p, start, length) => {
      calls.read.push({ start, length });
      if (readErr) throw readErr;
      return Buffer.from(state.text, 'utf8').subarray(start, start + length).toString('utf8');
    },
    logRefusal: (line) => logs.push(line),
  });
  return { ipc, logs, calls, state };
}

process.stdout.write('\nDependencies are required\n');
for (const name of ['assessSender', 'getLogFile', 'statFile', 'readTail']) {
  const deps = { assessSender() {}, getLogFile() {}, statFile() {}, readTail() {} };
  delete deps[name];
  let threw = false;
  try { createComposerLogIpc(deps); } catch (e) { threw = new RegExp(name).test(e.message); }
  assert(threw, `missing ${name} throws, naming it`);
}

process.stdout.write('\nTrusted sender first\n');
{
  const { ipc, logs, calls } = make({ trusted: false });
  eq(ipc.handleRead({}), { ok: false, reason: 'untrusted-sender' }, 'an untrusted sender is refused');
  eq(calls.stat, 0, 'nothing is read for an untrusted sender');
  assert(logs.length === 1 && /refused: untrusted-sender/.test(logs[0]), 'the refusal is logged');
}

process.stdout.write('\nReads the log\n');
{
  const { ipc, calls } = make();
  const res = ipc.handleRead({});
  assert(res.ok === true, 'a good log reads ok');
  eq(res.records.map((r) => r.seq), [1, 2, 3], 'every record comes back in order');
  eq(res.records[0].text, 'message 1', 'record fields come back');
  eq(res.unreadable, 0, 'no unreadable lines');
  eq(res.truncated, false, 'a small log is not truncated');
  eq(calls.read[0].start, 0, 'a small log is read from its start');
}

process.stdout.write('\nUnreadable lines are counted, never dropped silently\n');
{
  const text = rec(1, 'a') + '\nnot json\n' + JSON.stringify({ v: 1, seq: 2, kind: 'nope' }) + '\n' + rec(3, 'c') + '\n';
  const res = make({ text }).ipc.handleRead({});
  eq(res.records.map((r) => r.seq), [1, 3], 'good records around bad lines come back');
  eq(res.unreadable, 2, 'two bad lines are counted');
}

process.stdout.write('\nOnly the newest part of a large log is read\n');
{
  const pad = 'x'.repeat(4000);
  const lines = [];
  let size = 0;
  let seq = 0;
  while (size < TAIL_BYTES + 100000) { seq += 1; const l = rec(seq, `${seq} ${pad}`); lines.push(l); size += Buffer.byteLength(l) + 1; }
  const text = lines.join('\n') + '\n';
  const { ipc, calls } = make({ text });
  const res = ipc.handleRead({});
  assert(res.ok === true, 'a large log reads ok');
  eq(calls.read[0].length, TAIL_BYTES, `at most ${TAIL_BYTES} bytes are read`);
  eq(calls.read[0].start, Buffer.byteLength(text) - TAIL_BYTES, 'the read is the end of the file');
  eq(res.truncated, true, 'the answer says older entries were left out');
  eq(res.unreadable, 0, 'the partial first line is dropped, not counted as unreadable');
  eq(res.records[res.records.length - 1].seq, seq, 'the newest record is there');
  assert(res.records.every((r, i, a) => i === 0 || r.seq === a[i - 1].seq + 1), 'the records read are whole and in order');
}

process.stdout.write('\nAt most MAX_RECORDS records\n');
{
  const res = make({ text: logText(MAX_RECORDS + 5) }).ipc.handleRead({});
  eq(res.records.length, MAX_RECORDS, `${MAX_RECORDS} records at most`);
  eq(res.records[0].seq, 6, 'the newest ones are kept');
  eq(res.truncated, true, 'and the answer says so');
}

process.stdout.write('\nRe-read only when the file changed\n');
{
  const { ipc, calls, state } = make();
  ipc.handleRead({});
  ipc.handleRead({});
  eq(calls.read.length, 1, 'an unchanged file is not read again');
  state.text += rec(4, 'new') + '\n';
  state.mtimeMs = 2;
  const res = ipc.handleRead({});
  eq(calls.read.length, 2, 'a changed file is read again');
  eq(res.records.length, 4, 'and the new record comes back');
  eq(calls.stat, 3, 'the file is checked on every read');
}

process.stdout.write('\nRefusals: named, logged once per reason\n');
{
  const { ipc, logs, calls } = make({ target: { reason: 'this Mako does not hold the profile lease' } });
  eq(ipc.handleRead({}), { ok: false, reason: REASON.NOT_OPEN }, 'no open log is refused');
  ipc.handleRead({});
  eq(calls.stat, 0, 'nothing is read when the log is not open');
  assert(logs.length === 1 && /composer-log-not-open.*profile lease/.test(logs[0]), 'logged once, with the reason');
}
{
  const { ipc } = make({ target: null });
  eq(ipc.handleRead({}), { ok: false, reason: REASON.NOT_OPEN }, 'a missing target is refused');
}
{
  const { ipc, logs } = make({ statErr: Object.assign(new Error('denied'), { code: 'EACCES' }) });
  eq(ipc.handleRead({}), { ok: false, reason: REASON.UNREADABLE }, 'a stat error is refused');
  ipc.handleRead({});
  assert(logs.length === 1 && /EACCES/.test(logs[0]), 'logged once, with the error code');
}
{
  const { ipc } = make({ statErr: Object.assign(new Error('none'), { code: 'ENOENT' }) });
  eq(ipc.handleRead({}), { ok: true, records: [], unreadable: 0, truncated: false }, 'no log file yet is an empty log');
}
{
  const { ipc } = make({ readErr: Object.assign(new Error('io'), { code: 'EIO' }) });
  eq(ipc.handleRead({}), { ok: false, reason: REASON.UNREADABLE }, 'a read error is refused');
}

process.stdout.write('\nWiring in main.js and preload.js\n');
{
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert(/ipcMain\.handle\('composer-log-read', \(e\) => composerLogIpc\.handleRead\(e\)\);/.test(main), 'composer-log-read passes only the event (no renderer payload)');
  assert(/assessSender: \(e\) => launcherGate\.assess\(e\),\r?\n  getLogFile:/.test(main), 'the channel is gated by the trusted-sender gate');
  assert(/composerLogRead: \(\) => ipcRenderer\.invoke\('composer-log-read'\),/.test(preload), 'preload exposes composerLogRead with no arguments');
  const block = main.slice(main.indexOf('const composerLogIpc'), main.indexOf("ipcMain.handle('composer-log-read'"));
  assert(block.length > 0 && !/\bappend\(|writeSync|writeFile|openSync\(p, '[aw]/.test(block), 'the wiring never writes the log');
  assert(/fs\.openSync\(p, 'r'\)/.test(block), 'the log is opened read-only');
}

process.stdout.write(`\ncomposer-log-ipc: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
