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

function make({ trusted = true, target = { file: FILE }, text = logText(3), statErr, readErr, mtimeMs = 1, runStartedAt } = {}) {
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
      return { size: Buffer.isBuffer(state.text) ? state.text.length : Buffer.byteLength(state.text, 'utf8'), mtimeMs: state.mtimeMs };
    },
    readBytes: (p, start, length) => {
      calls.read.push({ start, length });
      if (readErr) throw readErr;
      const all = Buffer.isBuffer(state.text) ? state.text : Buffer.from(state.text, 'utf8');
      return all.subarray(start, start + length);
    },
    logRefusal: (line) => logs.push(line),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
  });
  return { ipc, logs, calls, state };
}

process.stdout.write('\nDependencies are required\n');
for (const name of ['assessSender', 'getLogFile', 'statFile', 'readBytes']) {
  const deps = { assessSender() {}, getLogFile() {}, statFile() {}, readBytes() {} };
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
  eq(calls.read.length, 2, 'an unchanged file is not read again (one tail read and one pane-summary read, once)');
  const oldSize = Buffer.byteLength(state.text, 'utf8');
  state.text += rec(4, 'new') + '\n';
  state.mtimeMs = 2;
  const res = ipc.handleRead({});
  eq(calls.read.length, 4, 'a changed file is read again');
  eq(calls.read[3].start, oldSize, 'and the pane summary reads only the appended bytes');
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
  eq(ipc.handleRead({}), { ok: true, records: [], unreadable: 0, truncated: false, paneRecords: [] }, 'no log file yet is an empty log');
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
  assert(/runStartedAt: MAKO_RUN_STARTED_AT,/.test(block) && /const MAKO_RUN_STARTED_AT = Date\.now\(\);/.test(main), 'worker C item 6 (2): marks come from this run\'s records only (the run start is passed in)');
  assert(/readBytes: \(p, start, length\) => \{/.test(block) && /return buf\.subarray\(0, got\);/.test(block), 'readBytes returns only the bytes read, as a Buffer');
}

process.stdout.write('\nThe whole-log pane summary keeps node marks past the tail (Codex P2 on #500)\n');
{
  const { MAX_RECORDS, FOLD_CHUNK_BYTES, createPaneFold } = require('./log-ipc');
  const C = require('../renderer/brain-conversation');
  const at = (seq) => new Date(T0 + seq * 1000).toISOString();
  const stateRec = (seq, pane, to) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'state', task_id: 'task-1', pane_id: pane, to });
  const receiptRec = (seq, pane, rs) => JSON.stringify(Object.assign({ v: 1, seq, at: at(seq), kind: 'receipt', pane_id: pane, receipt_state: rs }, rs === 'unreadable' ? { reason: 'not JSON' } : {}));
  // pane-a starts working at seq 1 and never stops; pane-b ends a run with no receipt at seq 3;
  // then MAX_RECORDS + 200 unrelated messages push both out of the tail.
  const lines = [stateRec(1, 'pane-a', 'working'), stateRec(2, 'pane-b', 'working'), stateRec(3, 'pane-b', 'turn_ended'), receiptRec(4, 'pane-b', 'none')];
  for (let i = 0; i < MAX_RECORDS + 200; i += 1) lines.push(rec(5 + i, `noise ${i}`));
  const { ipc } = make({ text: lines.join('\n') + '\n' });
  const res = ipc.handleRead({});
  eq(res.ok, true, 'the read succeeds');
  eq(require('./event-log').parseLogText(lines.join('\n') + '\n').problems.length, 0, 'every test record fits the event-record schema');
  assert(!res.records.some((r) => r.pane_id), 'the tail no longer holds either pane\'s records');
  const later = T0 + 2 * 60 * 60 * 1000; // two hours on: pane-a's run is long
  const full = C.paneMarks(lines.map((l) => JSON.parse(l)), later);
  const fromSummary = C.paneMarks(res.paneRecords, later);
  // The marks a node shows; a pane with none shows the same as a pane not listed.
  const words = (m) => Array.from(m.entries()).map(([id, mk]) => [id, C.markWords(mk)]).filter(([, w]) => w.length).sort();
  eq(words(fromSummary), words(full), 'marks from the summary match marks from the whole log');
  eq(words(fromSummary), [['pane-a', ['Long run']], ['pane-b', ['No receipt']]], 'pane-a keeps Long run and pane-b keeps No receipt');
  eq(C.paneMarks(res.records, later).size, 0, 'while marks from the tail alone would have lost both');

  // The fold gives the same marks as the whole log for any order of events (a seeded walk).
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const states = ['starting', 'working', 'needs_you', 'turn_ended', 'paused', 'stalled', 'waiting_for_reset', 'gone'];
  let allSame = true;
  for (let trial = 0; trial < 200; trial += 1) {
    const recs = [];
    for (let s = 1; s <= 40; s += 1) {
      const pane = `p${rand(3)}`;
      recs.push(JSON.parse(rand(3) === 0 ? receiptRec(s, pane, ['unreadable', 'none'][rand(2)]) : stateRec(s, pane, states[rand(states.length)])));
      const last = recs[recs.length - 1];
      if (last.kind === 'state' && last.to === 'working' && rand(2)) last.from = ['stalled', 'waiting_for_reset'][rand(2)];
    }
    const f = createPaneFold();
    for (const r of recs) f.add(r);
    const now = T0 + rand(4) * 60 * 60 * 1000;
    if (JSON.stringify(words(C.paneMarks(recs, now))) !== JSON.stringify(words(C.paneMarks(f.records(), now)))) allSame = false;
  }
  assert(allSame, '200 random event orders: the fold\'s records give the same marks as every record');

  // Only whole lines are folded: a line still being written waits for the next read.
  const part = make({ text: stateRec(1, 'pane-a', 'working') + '\n' + stateRec(2, 'pane-b', 'working').slice(0, 20) });
  eq(part.ipc.handleRead({}).paneRecords.map((r) => r.pane_id), ['pane-a'], 'a half-written last line is not folded');
  part.state.text = stateRec(1, 'pane-a', 'working') + '\n' + stateRec(2, 'pane-b', 'working') + '\n';
  part.state.mtimeMs = 2;
  eq(part.ipc.handleRead({}).paneRecords.map((r) => r.pane_id), ['pane-a', 'pane-b'], 'and is folded once it is whole');

  // A file that shrank (archived and started again) is folded from the start.
  part.state.text = stateRec(1, 'pane-c', 'working') + '\n';
  part.state.mtimeMs = 3;
  eq(part.ipc.handleRead({}).paneRecords.map((r) => r.pane_id), ['pane-c'], 'a file that shrank starts a new summary');

  // A read failure in the fold refuses visibly and starts again next time.
  let fail = true;
  const flaky = createComposerLogIpc({
    assessSender: () => ({ ok: true }), getLogFile: () => ({ file: FILE }),
    statFile: () => ({ size: 10, mtimeMs: fail ? 1 : 2 }),
    readBytes: (p, start) => { if (fail && start === 0 && flaky.reads++ > 0) { const e = new Error('x'); e.code = 'EIO'; throw e; } return Buffer.from('x'.repeat(9) + '\n'); },
  });
  flaky.reads = 0;
  eq(flaky.handleRead({}), { ok: false, reason: 'composer-log-unreadable' }, 'a failed pane-summary read refuses the answer');
  fail = false;
  eq(flaky.handleRead({}).ok, true, 'and the next read starts the summary again');
  assert(FOLD_CHUNK_BYTES >= 64 * 1024, 'each fold read is larger than the longest line the log allows');

  // A read that isn't bytes refuses visibly.
  const notBytes = createComposerLogIpc({
    assessSender: () => ({ ok: true }), getLogFile: () => ({ file: FILE }),
    statFile: () => ({ size: 10, mtimeMs: 1 }), readBytes: () => 'x'.repeat(9) + '\n',
  });
  eq(notBytes.handleRead({}), { ok: false, reason: 'composer-log-unreadable' }, 'a read that returns text, not bytes, is refused');
  let n2 = 0;
  const foldNotBytes = createComposerLogIpc({
    assessSender: () => ({ ok: true }), getLogFile: () => ({ file: FILE }),
    statFile: () => ({ size: 10, mtimeMs: 1 }), readBytes: () => (n2++ === 0 ? Buffer.from('x'.repeat(9) + '\n') : 'x'.repeat(9) + '\n'),
  });
  eq(foldNotBytes.handleRead({}), { ok: false, reason: 'composer-log-unreadable' }, 'a fold read that returns text, not bytes, is refused too');

  // The file shrinks (archived) between the stat and a fold read: that answer has no summary and
  // isn't cached, and the next read folds the new file from its start.
  const big = Buffer.from(stateRec(1, 'pane-a', 'working') + '\n');
  let shrunk = false;
  let n3 = 0;
  const shrinking = createComposerLogIpc({
    assessSender: () => ({ ok: true }), getLogFile: () => ({ file: FILE }),
    statFile: () => ({ size: big.length, mtimeMs: 1 }),
    readBytes: (p, start, len) => { n3 += 1; return (shrunk && n3 === 2) ? Buffer.alloc(0) : big.subarray(start, start + len); },
  });
  shrunk = true;
  const s1 = shrinking.handleRead({});
  eq([s1.ok, s1.paneRecords, s1.paneSummaryPending], [true, null, true], 'an empty fold read gives no summary and says it is pending');
  eq(shrinking.handleRead({}).paneRecords.map((r) => r.pane_id), ['pane-a'], 'and the next read, though nothing changed, folds the file again');
}

process.stdout.write('\nThe fold counts raw bytes, so a torn multi-byte line never moves it into the next line (issue #710)\n');
{
  const at = (seq) => new Date(T0 + seq * 1000).toISOString();
  const stateRec = (seq, pane, to) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'state', task_id: 'task-1', pane_id: pane, to });
  // A message line cut inside a 4-byte character (a kill mid-append), then a whole state record.
  const torn = Buffer.from(rec(1, 'torn \u{1F988}\u{1F988}'), 'utf8');
  const cut = torn.subarray(0, torn.length - 5); // ends one byte into the last emoji (its lead byte)
  assert(Buffer.from(cut.toString('utf8'), 'utf8').length > cut.length, 'the cut decodes to more bytes than it has (the U+FFFD the old count used)');
  const text = Buffer.concat([cut, Buffer.from('\n' + stateRec(2, 'pane-a', 'working') + '\n' + stateRec(3, 'pane-b', 'working') + '\n')]);
  const { ipc, calls, state } = make({ text });
  eq(ipc.handleRead({}).paneRecords.map((r) => r.pane_id), ['pane-a', 'pane-b'], 'both records after the torn line are folded');
  state.text = Buffer.concat([text, Buffer.from(stateRec(4, 'pane-c', 'working') + '\n')]);
  state.mtimeMs = 2;
  const res = ipc.handleRead({});
  eq(calls.read[calls.read.length - 1].start, text.length, 'the next fold read starts exactly at the old end of the file');
  eq(res.paneRecords.map((r) => r.pane_id), ['pane-a', 'pane-b', 'pane-c'], 'and the appended record is folded whole');
}

process.stdout.write('\nA pane record across a fold chunk boundary is folded (issue #710)\n');
{
  const { FOLD_CHUNK_BYTES } = require('./log-ipc');
  const at = (seq) => new Date(T0 + seq * 1000).toISOString();
  const stateRec = (seq, pane, to) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'state', task_id: 'task-1', pane_id: pane, to });
  const lines = [];
  let size = 0;
  let seq = 0;
  const pad = 'y'.repeat(30000);
  // Fill to just short of the chunk end, so the next record's line straddles it.
  while (size < FOLD_CHUNK_BYTES - 40000) { seq += 1; const l = rec(seq, pad); lines.push(l); size += Buffer.byteLength(l) + 1; }
  seq += 1;
  const straddle = stateRec(seq, 'pane-x', 'working');
  const fill = rec(seq + 1, 'z'.repeat(FOLD_CHUNK_BYTES - size - 100 - Buffer.byteLength(rec(seq + 1, '')) ));
  lines.push(fill);
  size += Buffer.byteLength(fill) + 1;
  assert(size < FOLD_CHUNK_BYTES && size + Buffer.byteLength(straddle) + 1 > FOLD_CHUNK_BYTES, 'the pane record straddles the first chunk\'s end');
  lines.push(straddle.replace(`"seq":${seq}`, `"seq":${seq + 2}`));
  const text = lines.join('\n') + '\n';
  const { ipc, calls } = make({ text });
  const res = ipc.handleRead({});
  eq(res.paneRecords.map((r) => r.pane_id), ['pane-x'], 'the straddling pane record is in the summary');
  assert(calls.read.slice(1).some((c) => c.start === size), 'the second fold read starts just after the first chunk\'s last line end (the first read of the call is the tail)');

  // A line with no line end longer than a whole chunk (corrupt) is skipped, and a good record after it is kept.
  const long = Buffer.alloc(FOLD_CHUNK_BYTES + 500, 0x41);
  const after = Buffer.from('\n' + stateRec(9, 'pane-y', 'working') + '\n');
  const r2 = make({ text: Buffer.concat([long, after]) }).ipc.handleRead({});
  eq(r2.paneRecords.map((r) => r.pane_id), ['pane-y'], 'a good record after an over-long line is folded');
}

process.stdout.write('\nA large log is folded a budget at a time, never all on the first read (issue #715)\n');
{
  const { FOLD_CHUNK_BYTES, FOLD_BUDGET_BYTES } = require('./log-ipc');
  const at = (seq) => new Date(T0 + seq * 1000).toISOString();
  const stateRec = (seq, pane, to) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'state', task_id: 'task-1', pane_id: pane, to });
  const line = rec(2, 'q'.repeat(60000));
  const n = Math.ceil((FOLD_BUDGET_BYTES * 2.5) / (Buffer.byteLength(line) + 1));
  // pane-a starts working first and ends its run at the very end: a summary of only the first
  // budget would show it still working (a false Long run).
  const parts = [stateRec(1, 'pane-a', 'working')];
  for (let i = 0; i < n; i += 1) parts.push(line);
  parts.push(stateRec(3, 'pane-a', 'turn_ended'));
  parts.push(stateRec(4, 'pane-b', 'working')); // still working at the end: the summary keeps it
  const big = Buffer.from(parts.join('\n') + '\n');
  const { ipc, calls } = make({ text: big });
  const foldBytes = () => calls.read.slice(1).reduce((a, c) => a + c.length, 0); // the first read is the tail
  let res = ipc.handleRead({});
  eq(calls.read[0].start, big.length - TAIL_BYTES, 'the first read of the call is the tail');
  eq(res.ok, true, 'the first read succeeds');
  eq([res.paneRecords, res.paneSummaryPending], [null, true], 'it carries no summary yet and says the summary is pending');
  assert(!Object.prototype.hasOwnProperty.call(res, 'marksSince'), 'worker C item 6 (2): with no run start, a pending answer has no marksSince');
  {
    // The same pending answer with a run start: it names the cut, and the tail's marks follow it.
    const C = require('../renderer/brain-conversation');
    const runStart = T0 + 2500;
    // seq must rise in the log; its time is before the run start, which is what the cut reads.
    const oldMark = JSON.stringify({ v: 1, seq: 5, at: new Date(T0 + 2000).toISOString(), kind: 'receipt', pane_id: 'pane-b', receipt_state: 'none' });
    const tailed = Buffer.concat([big, Buffer.from(oldMark + '\n')]);
    const pr = make({ text: tailed, runStartedAt: runStart }).ipc.handleRead({});
    eq([pr.paneSummaryPending, pr.marksSince], [true, runStart], 'worker C item 6 (2): a pending answer carries marksSince, the run start');
    eq(pr.runStartedAt, runStart, '#1171: and the run start for the shark');
    assert(pr.records.some((r) => r.kind === 'receipt' && r.pane_id === 'pane-b'), 'the earlier run\'s receipt is in the tail');
    eq(C.markWords(C.paneMarks(pr.records, T0 + 10000, pr.marksSince).get('pane-b')), [], 'the tail fallback, cut at marksSince, shows no mark from the earlier run');
    assert(C.markWords(C.paneMarks(pr.records, T0 + 10000).get('pane-b')).includes('No receipt'), 'without the cut the earlier run\'s mark would show (the control)');
  }
  assert(foldBytes() <= FOLD_BUDGET_BYTES, `the first read folds at most ${FOLD_BUDGET_BYTES} bytes (folded ${foldBytes()})`);
  assert(res.records.length > 0, 'the tail still comes back, so the conversation draws at once');
  let reads = 1;
  while (res.paneSummaryPending && reads < 10) { res = ipc.handleRead({}); reads += 1; }
  eq(reads, Math.ceil(big.length / FOLD_BUDGET_BYTES), 'an unchanged file goes on folding at each poll until it has caught up');
  eq(res.paneSummaryPending, undefined, 'then the summary is no longer pending');
  eq(res.paneRecords.map((r) => [r.pane_id, r.to]), [['pane-b', 'working']], 'the whole-log summary keeps pane-b\'s run and drops pane-a\'s ended one');
  const before = calls.read.length;
  ipc.handleRead({});
  eq(calls.read.length, before, 'once caught up, an unchanged file is not read again');
  assert(FOLD_BUDGET_BYTES >= FOLD_CHUNK_BYTES, 'the budget is at least one chunk');
}

process.stdout.write('\nWorker C item 6 (2): yesterday\'s mark never lands on today\'s pane\n');
{
  const C = require('../renderer/brain-conversation');
  const { createPaneFold } = require('./log-ipc');
  const at = (seq) => new Date(T0 + seq * 1000).toISOString();
  const stateRec = (seq, pane, to) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'state', task_id: 'task-1', pane_id: pane, to });
  const receiptRec = (seq, pane, rs) => JSON.stringify({ v: 1, seq, at: at(seq), kind: 'receipt', pane_id: pane, receipt_state: rs });
  // An earlier run (seq 1-2) left pane-1 with "No receipt"; this run starts at seq 10 and its own
  // pane-1 (pane ids restart each launch) has only a working record.
  const text = [stateRec(1, 'pane-1', 'turn_ended'), receiptRec(2, 'pane-1', 'none'), stateRec(11, 'pane-2', 'turn_ended'), receiptRec(12, 'pane-2', 'none')].join('\n') + '\n';
  const { ipc } = make({ text, runStartedAt: T0 + 10 * 1000 });
  const res = ipc.handleRead({});
  eq(res.paneRecords.map((r) => [r.pane_id, r.seq]), [['pane-2', 12]], 'the pane summary holds only this run\'s records');
  eq([res.runStartedAt, ipc.handleRead({}).runStartedAt], [T0 + 10 * 1000, T0 + 10 * 1000], '#1171: a full answer, and the cached one, carry the run start');
  eq(make({ runStartedAt: T0, statErr: Object.assign(new Error('none'), { code: 'ENOENT' }) }).ipc.handleRead({}).runStartedAt, T0, '#1171: so does the answer when there is no log yet');
  assert(!Object.prototype.hasOwnProperty.call(make({ text }).ipc.handleRead({}), 'runStartedAt'), '#1171: with no run start given, an answer has none');
  eq(C.markWords(C.paneMarks(res.paneRecords, T0 + 20 * 1000).get('pane-1')), [], 'pane-1 shows no mark from the earlier run');
  eq(C.markWords(C.paneMarks(res.paneRecords, T0 + 20 * 1000).get('pane-2')), ['No receipt'], 'this run\'s own mark stays');
  // A pane's mark is cleared when it starts (its first record is "starting").
  const f = createPaneFold();
  for (const line of [receiptRec(11, 'pane-3', 'unreadable'), stateRec(13, 'pane-3', 'starting')]) f.add(JSON.parse(line));
  eq(f.records().map((r) => r.kind), [], 'the fold drops a pane\'s receipt once that pane starts again');
  eq(C.markWords(C.paneMarks(f.records().concat([]), T0).get('pane-3')), [], 'no mark on a pane that just started');
  const all = [receiptRec(11, 'pane-3', 'none'), stateRec(13, 'pane-3', 'starting')].map((l) => JSON.parse(l));
  eq(C.markWords(C.paneMarks(all, T0).get('pane-3')), [], 'paneMarks over every record: "starting" clears the mark too');
  // While the summary is pending, the tail falls back with the run start, so its marks are this run's too.
  eq(C.markWords(C.paneMarks(JSON.parse('[' + text.trim().split('\n').join(',') + ']'), T0 + 20 * 1000, T0 + 10 * 1000).get('pane-1')), [], 'the tail fallback with marksSince: no mark from the earlier run');
  let threw = false;
  try { make({ text, runStartedAt: 'yesterday' }); } catch (e) { threw = /runStartedAt/.test(e.message); }
  assert(threw, 'a run start that is not a time throws, naming it (never a silent "every record")');
}

process.stdout.write(`\ncomposer-log-ipc: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
