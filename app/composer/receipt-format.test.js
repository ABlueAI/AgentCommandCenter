'use strict';
// Run: node app/composer/receipt-format.test.js
//
// S80 (docs/COMPOSER-V1.md "V4a"): a Claude worker is told the exact form of its report with every
// brief. The form Mako shows passes Mako's own check, names every field the check requires and every
// allowed value, and copying it back unchanged never reads as done. Shown on the real Claude adapter,
// event log, Stop hook record and receipt check, with a stand-in pane.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { schemas, parseReceiptMessage, RECEIPT_FENCE, RECEIPT_MAX_BYTES, CERTAINTY_LABELS, BRIEF_MIN, BRIEF_MAX } = require('./contracts');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter, PASTE_START, PASTE_END, MAX_SEND_CHARS } = require('./adapters');
const { buildRecord } = require('./receipt-hook');
const { RECEIPT_FORMAT, EXAMPLE, OPTIONAL_RULES, NOT_TOLD, formatFor, withReceiptFormat } = require('./receipt-format');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stderr.write(`  x FAIL: ${name}: ${e.message}\n`); }
}

const block = (o) => `Done.\n\n\`\`\`${RECEIPT_FENCE}\n${typeof o === 'string' ? o : JSON.stringify(o)}\n\`\`\``;
const TASK = { task_id: 'task-a', lane_id: 'lane-1', repo: 'AgentCommandCenter', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1 };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-receipt-format-'));

async function startedLane() {
  const log = createEventLog({ dir: root });
  log.readBack();
  const writes = [];
  const pane = { last: undefined };
  const adapter = createClaudeAdapter({
    log, records: [], fencedRoles: new Set(),
    launch: async () => ({ ok: true, pane_id: 'pane-1' }),
    write: (id, data) => { writes.push(data); return { ok: true }; },
    status: () => ({ pane_id: 'pane-1', state: 'turn_ended', since: '2026-12-29T10:00:00Z', model: 'opus-5.5', effort: 'high', tier: 1 }),
    lastMessage: () => pane.last,
    mintSessionId: () => '00000000-0000-4000-8000-000000000001',
    isPaused: () => false,
  });
  await adapter.start(TASK);
  return { adapter, writes, pane, logText: () => fs.readFileSync(log.file, 'utf8') };
}

(async () => {
  await test('the form shown passes Mako\'s own check as it stands', () => {
    const r = parseReceiptMessage(RECEIPT_FORMAT);
    assert.equal(r.state, 'ok', r.reason);
    assert.deepEqual(r.receipt, EXAMPLE);
  });

  await test('a worker that copies the form back unchanged is never read as done', () => {
    assert.equal(parseReceiptMessage(RECEIPT_FORMAT).receipt.outcome, 'failed');
  });

  await test('every field the check requires is in the form, and leaving one out is refused', () => {
    const bare = { v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] };
    assert.equal(parseReceiptMessage(block(bare)).state, 'ok', 'the smallest report the rules describe passes');
    for (const field of Object.keys(bare)) {
      const cut = { ...bare };
      delete cut[field];
      assert.equal(parseReceiptMessage(block(cut)).state, 'unreadable', `${field} is required`);
      assert.match(RECEIPT_FORMAT, new RegExp(`[ ,]${field}[ ,.(]`), `the rules name ${field}`);
    }
  });

  await test('every field the check knows is named to the worker, or left out for a written reason', () => {
    const known = Object.keys(schemas.Receipt.shape);
    for (const field of known) {
      const told = field in EXAMPLE || (field in OPTIONAL_RULES && RECEIPT_FORMAT.includes(OPTIONAL_RULES[field]));
      assert.ok(told !== (field in NOT_TOLD), `${field}: name it in the form (OPTIONAL_RULES), or say in NOT_TOLD why not`);
    }
    const item = (list) => Object.keys(schemas.Receipt.shape[list].element.shape).sort();
    assert.deepEqual(item('tests'), Object.keys(EXAMPLE.tests[0]).sort());
    assert.deepEqual(item('claims'), Object.keys(EXAMPLE.claims[0]).sort());
  });

  await test('an optional field is named only once the check knows it, never before', () => {
    const base = Object.keys(EXAMPLE);
    for (const [field, rule] of Object.entries(OPTIONAL_RULES)) {
      assert.ok(!formatFor(base).includes(rule) && formatFor([...base, field]).includes(rule), field);
      assert.match(rule, new RegExp(`^- ${field}\\b`));
    }
    for (const field of Object.keys(NOT_TOLD)) assert.ok(!formatFor([...base, field]).includes(field), field);
  });

  await test('every value the check knows is in the rules, and passes', () => {
    const { outcome, tests, claims } = schemas.Receipt.shape;
    const sets = [
      [outcome.options, (v) => ({ outcome: v })],
      [tests.element.shape.result.options, (v) => ({ tests: [{ command: 'npm test', result: v }] })],
      [claims.element.shape.certainty.options, (v) => ({ claims: [{ text: 'x', certainty: v }] })],
    ];
    assert.deepEqual(claims.element.shape.certainty.options, CERTAINTY_LABELS);
    for (const [values, put] of sets) {
      assert.ok(values.length > 1);
      for (const v of values) {
        assert.ok(RECEIPT_FORMAT.includes(`"${v}"`), v);
        assert.equal(parseReceiptMessage(block({ ...EXAMPLE, ...put(v) })).state, 'ok', v);
      }
    }
  });

  await test('the limits it gives are inside the ones Mako checks', () => {
    const text = 'x'.repeat(300);
    assert.equal(parseReceiptMessage(block({ ...EXAMPLE, tests: [{ command: text, result: 'pass', summary: text }], open_questions: [text], claims: [{ text, certainty: 'verified' }] })).state, 'ok');
    assert.ok(Buffer.byteLength('\u4e2d'.repeat(5000)) < RECEIPT_MAX_BYTES, '5,000 characters fit in the size cap in any script');
    assert.ok(RECEIPT_FORMAT.includes('5,000 characters') && RECEIPT_FORMAT.includes('300 characters'));
    const full = (files, n) => ({ ...EXAMPLE, files_changed: Array(files).fill('a.js'), tests: Array(n).fill({ command: 'x', result: 'pass' }), open_questions: Array(n).fill('x'), claims: Array(n).fill({ text: 'x', certainty: 'verified' }) });
    assert.equal(parseReceiptMessage(block(full(200, 50))).state, 'ok');
    assert.equal(parseReceiptMessage(block(full(201, 50))).state, 'unreadable');
    assert.equal(parseReceiptMessage(block(full(200, 51))).state, 'unreadable');
    assert.ok(RECEIPT_FORMAT.includes('At most 200 files in files_changed and 50 entries in any other list'));
  });

  await test('Mako\'s text can\'t end the paste, press Enter or carry a hidden character', () => {
    assert.doesNotMatch(formatFor(Object.keys(OPTIONAL_RULES)), /[^\n\x20-\x7e]/, 'printable ASCII and newlines only');
    assert.ok(formatFor(Object.keys(OPTIONAL_RULES)).length < 2500, `short enough to go with every brief (${RECEIPT_FORMAT.length})`);
  });

  await test('the real adapter types the brief, then the form, in one paste, with every brief', async () => {
    const { adapter, writes, logText } = await startedLane();
    const brief = 'Fix the date case in src/example.js and its test. '.repeat(5);
    assert.ok(brief.length >= BRIEF_MIN && brief.length <= BRIEF_MAX, 'a brief of an allowed length');
    for (const text of [brief, 'Again: ' + brief]) {
      await adapter.send('pane-1', text);
      assert.equal(writes.pop(), PASTE_START + text + '\n\n' + RECEIPT_FORMAT + PASTE_END + '\r');
    }
    assert.ok(logText().includes(brief.slice(0, 40)), 'the event log keeps the brief');
    assert.ok(!logText().includes('How to end'), 'without the fixed text');
    await adapter.send('pane-1', 'b'.repeat(MAX_SEND_CHARS));
    assert.equal(writes.pop().length, PASTE_START.length + withReceiptFormat('b'.repeat(MAX_SEND_CHARS)).length + PASTE_END.length + 1, 'the longest text allowed goes in whole');
  });

  await test('a worker that follows the form is read as done, through the Stop hook\'s record', async () => {
    const { adapter, pane } = await startedLane();
    const answer = block({ v: 1, outcome: 'done', files_changed: ['src/example.js'], tests: [{ command: 'npm test', result: 'pass' }], open_questions: [], claims: [] });
    const record = buildRecord(JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: answer }), '2026-12-29T10:00:00Z');
    assert.equal(record.state, 'text');
    pane.last = record.message;
    const read = await adapter.receipt('pane-1');
    assert.equal(read.receipt_state, 'ok');
    assert.equal(read.receipt.outcome, 'done');
    pane.last = 'All done, the date case works now.';
    assert.equal((await adapter.receipt('pane-1')).receipt_state, 'none', 'without the block there is no report: what every worker did before this');
  });

  fs.rmSync(root, { recursive: true, force: true });
  process.stdout.write(`\ncomposer-receipt-format: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
