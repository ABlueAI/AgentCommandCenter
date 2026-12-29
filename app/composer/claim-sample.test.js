'use strict';
// S91, issue #666 part 3: the weekly sample drawn from the event log (claim-sample.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { createClaimSample, lastWeek } = require('./claim-sample');
const { createEventLog, MAX_LOG_BYTES } = require('./event-log');
const cc = require('./claim-check');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async () => { try { await run(); passed++; } catch (error) { failed++; throw error; } });
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-claim-sample-'));
after(() => { fs.rmSync(TMP, { recursive: true, force: true }); process.stdout.write(`claim-sample: ${passed} passed, ${failed} failed\n`); });

const MONDAY = Date.parse('2026-12-28T22:00:00Z'); // W53; the week before is W52, 21 to 27 December
const WEEK = '2026-W52';
let folders = 0;
// The real event log in a fresh folder, with its own clock.
function rig(randomInt) {
  const dir = path.join(TMP, `run-${++folders}`);
  const sampleDir = path.join(dir, 'claim-samples');
  let at = '';
  const log = createEventLog({ dir, fs, now: () => new Date(at) });
  log.readBack();
  const r = { dir, log, logged: [], file: path.join(sampleDir, `${WEEK}.json`) };
  r.event = (when, event) => {
    at = when;
    const res = log.append(event);
    assert.ok(res.ok, res.reason);
  };
  r.receipt = (when, pane, texts) => r.event(when, { kind: 'receipt', pane_id: pane, receipt_state: 'ok', receipt: { v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: texts.map((text) => ({ text, certainty: 'verified' })) } });
  r.archive = (when) => { at = when; assert.ok(log.archive().ok); };
  // Each call is a new sampler, as after a restart.
  r.line = (now = MONDAY, useFs = fs) => createClaimSample({ fs: useFs, logDir: () => dir, sampleDir: () => sampleDir, log: (l) => r.logged.push(l), ...(randomInt ? { randomInt } : {}) }).line(now);
  r.stored = () => JSON.parse(fs.readFileSync(r.file, 'utf8')).sample;
  return r;
}
const many = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i}`);

test('last week is Monday to Sunday, UTC, also over New Year', () => {
  const span = (iso) => { const s = lastWeek(Date.parse(iso)); return [s.week, new Date(s.from).toISOString(), new Date(s.to).toISOString()]; };
  const w52 = [WEEK, '2026-12-21T00:00:00.000Z', '2026-12-28T00:00:00.000Z'];
  assert.deepEqual(span('2026-12-28T00:00:00Z'), w52);
  assert.deepEqual(span('2027-01-03T23:59:59Z'), w52);
  assert.deepEqual(span('2027-01-04T00:00:00Z'), ['2026-W53', w52[2], '2027-01-04T00:00:00.000Z']);
});

test('20 of last week\'s claims are drawn once, kept across a restart, and scored', () => {
  const r = rig();
  r.receipt('2026-12-20T23:59:59Z', 'pane-a', ['too early']);
  r.receipt('2026-12-21T00:00:00Z', 'pane-a', many(15, 'monday'));
  r.receipt('2026-12-27T23:59:59Z', 'pane-b', many(15, 'sunday'));
  r.receipt('2026-12-28T00:00:00Z', 'pane-b', ['too late']);
  assert.equal(r.line(), `Claim sample ${WEEK}: not scored`);
  const first = r.stored();
  assert.equal(first.items.length, 20);
  assert.ok(first.items.every((c) => /^(monday|sunday) \d+$/.test(c.text) && c.check === 'not_cross_checked' && c.certainty === 'verified'));
  assert.equal(r.line(Date.parse('2027-01-03T22:00:00Z')), `Claim sample ${WEEK}: not scored`);
  assert.deepEqual(r.stored(), first, 'the same 20 all week');
  const store = cc.createSampleStore({ fs, dir: path.dirname(r.file) });
  store.saveScores(WEEK, Object.fromEntries(first.items.map((c, i) => [c.id, i < 18 ? 'right' : 'wrong'])));
  assert.match(r.line(), /20 of 20 scored, 18 right, 2 wrong/);
});

test('fewer than 20, none, and no log yet are said', () => {
  const few = rig();
  few.receipt('2026-12-22T10:00:00Z', 'pane-a', many(3, 'claim'));
  assert.equal(few.line(), `Claim sample ${WEEK}: not scored (drew 3 of 20: only 3 claims reached you this week)`);
  assert.match(rig().line(), /no claims to draw \(drew 0 of 20/);
});

test('a receipt recorded again adds nothing; the same words about other work count', () => {
  const r = rig();
  r.receipt('2026-12-14T10:00:00Z', 'pane-a', ['an older week']);
  r.archive('2026-12-15T09:00:00Z');
  r.receipt('2026-12-22T10:00:00Z', 'pane-a', ['tests pass', 'two']);
  r.receipt('2026-12-22T10:00:05Z', 'pane-a', ['tests pass', 'two']); // read again
  r.event('2026-12-22T11:00:00Z', { kind: 'intent', action: 'send', task_id: 't1', lane_id: 'l1', pane_id: 'pane-a', provider: 'claude', model: 'opus', effort: 'high', tier: 1 });
  r.receipt('2026-12-22T12:00:00Z', 'pane-a', ['tests pass']); // another brief
  r.event('2026-12-23T08:00:00Z', { kind: 'state', pane_id: 'pane-a', to: 'starting' });
  r.receipt('2026-12-23T08:30:00Z', 'pane-a', ['tests pass']); // another pane with the same id
  r.archive('2026-12-23T09:00:00Z');
  r.receipt('2026-12-24T10:00:00Z', 'pane-a', ['tests pass']); // and another Mako's
  r.receipt('2026-12-24T11:00:00Z', 'pane-b', ['tests pass']);
  assert.match(r.line(), /only 6 claims/);
  assert.equal(new Set(r.stored().items.map((c) => c.id)).size, 6, 'ids stay unique though seq starts again');
});

test('a blank claim, a report that can\'t be read and a broken record are named, and stop nothing', () => {
  const r = rig();
  r.receipt('2026-12-22T10:00:00Z', 'pane-a', ['good', ' \n ']);
  const bad = { kind: 'receipt', receipt_state: 'unreadable', reason: 'not JSON' };
  r.event('2026-12-22T10:00:00Z', { ...bad, pane_id: 'pane-b' });
  r.event('2026-12-22T10:00:05Z', { ...bad, pane_id: 'pane-b' });
  r.event('2026-12-22T10:00:00Z', { ...bad, pane_id: 'pane-c' });
  r.receipt('2026-12-22T10:01:00Z', 'pane-c', ['read in the end']);
  r.event('2026-12-29T10:00:00Z', { ...bad, pane_id: 'pane-d' }); // this week's
  fs.appendFileSync(path.join(r.dir, 'event-log.jsonl'), 'not json\n');
  const want = `Claim sample ${WEEK}: not scored (drew 2 of 20: only 2 claims reached you this week) (1 report could not be read; 1 blank claim left out; 1 broken record in the event log, maybe from another week)`;
  assert.equal(r.line(), want);
  assert.equal(r.line(), want, 'and from the kept sample');
});

test('a read that failed for a moment neither repeats a report nor calls it unreadable', () => {
  const bad = { kind: 'receipt', receipt_state: 'unreadable', reason: 'the file is locked' };
  const at = '2026-12-22T10:00:00Z';
  const stop = { kind: 'intent', action: 'interrupt', task_id: 't1', lane_id: 'l1', provider: 'claude', model: 'opus', effort: 'high', tier: 1 };
  const r = rig();
  r.receipt(at, 'pane-a', ['one']); r.event(at, { ...bad, pane_id: 'pane-a' }); r.receipt(at, 'pane-a', ['one']);
  r.receipt(at, 'pane-b', ['two']); r.event(at, { ...bad, pane_id: 'pane-b' });
  r.event(at, { ...bad, pane_id: 'pane-c' }); r.event(at, { ...stop, pane_id: 'pane-c' }); r.receipt(at, 'pane-c', ['three']);
  r.event(at, { ...bad, pane_id: 'pane-d' }); r.event(at, { kind: 'receipt', receipt_state: 'none', pane_id: 'pane-d' });
  assert.equal(r.line(), `Claim sample ${WEEK}: not scored (drew 3 of 20: only 3 claims reached you this week)`);
});

test('a failed step is named, without a file path in the note, and tried again', () => {
  const r = rig();
  r.receipt('2026-12-22T10:00:00Z', 'pane-a', many(2, 'claim'));
  const fail = (call, match, code) => ({ ...fs, [call]: (file, ...rest) => {
    if (String(file).includes(match)) throw Object.assign(new Error(`${code}: open '${file}'`), { code });
    return fs[call](file, ...rest);
  } });
  for (const [useFs, why] of [
    [fail('readdirSync', r.dir, 'EACCES'), 'listing the event logs: EACCES'],
    [fail('readFileSync', 'event-log.jsonl', 'EBUSY'), 'reading event-log.jsonl: EBUSY'],
    [{ ...fs, statSync: () => ({ size: MAX_LOG_BYTES + 1 }) }, 'reading event-log.jsonl: over the read limit'],
    [fail('writeFileSync', WEEK, 'ENOSPC'), 'saving the sample: ENOSPC'],
  ]) {
    r.logged.length = 0;
    assert.equal(r.line(MONDAY, useFs), `Claim sample ${WEEK}: not drawn (${why})`);
    assert.ok(r.logged.length === 1 && r.logged[0].includes(why), 'the log has the whole reason');
    assert.equal(fs.existsSync(r.file), false);
  }
  assert.match(r.line(), /only 2 claims/);
  fs.writeFileSync(r.file, '{');
  assert.equal(r.line(), `Claim sample ${WEEK}: unreadable (the sample file is not JSON)`);
});

test('a week over claim-check\'s limit is still drawn, and by the random draw', () => {
  const r = rig(() => 0); // always the first: the thinning drops claims from the front
  const perReceipt = 50;
  for (let i = 0; i < cc.MAX_CLAIMS / perReceipt + 1; i++) r.receipt('2026-12-22T10:00:00Z', `pane-${i}`, many(perReceipt, `p${i}`));
  assert.equal(r.line(), `Claim sample ${WEEK}: not scored`);
  assert.equal(r.stored().items[0].text, 'p1 0');
});
