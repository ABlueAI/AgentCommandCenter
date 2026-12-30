'use strict';
// Run: node app/renderer/brain-security-details.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): "a finding the worker marks as security [goes out] as its
// title and severity only; the details go to Blue in the app". One real report through the real Claude
// adapter and event log: what lane-pr-comment.js would post, and what the brain tab's conversation draws
// from the log, on a small stand-in DOM. No GitHub call and no real worker.

const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./brain-conversation');
const { buildComment } = require('../composer/lane-pr-comment');
const { createClaudeAdapter } = require('../composer/adapters');
const { createEventLog } = require('../composer/event-log');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
class Node {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.own = ''; this.className = ''; }
  set textContent(t) { this.own = String(t); this.kids = []; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join('\n'); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { this.kids.push(n); return n; }
  all(k) { return this.kids.flatMap((c) => [...(k in c.attrs ? [c] : []), ...c.all(k)]); }
}
const doc = { createElement: (t) => new Node(t) };
const cards = (records) => C.renderEntries(doc, C.conversation(records)).all('data-entry').filter((n) => n.attrs['data-entry'] !== 'worker' || /security finding/.test(n.textContent));

const DETAIL = 'A name with ../ in it writes outside the folder.\nTry it with ../../notes.txt <img src=x onerror=alert(1)>';
const RECEIPT = {
  v: 1, outcome: 'done', files_changed: ['app/a.js'], tests: [], open_questions: [], claims: [],
  pr_comment: { text: 'Review done.', findings: [
    { title: 'File names are not checked', severity: 'high', security: true, detail: DETAIL },
    { title: 'A second one', severity: 'low', security: true },
    { title: 'A slow loop', severity: 'medium', security: false, detail: 'It reads the list twice.' },
  ] },
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-security-details-'));

async function logged(receipt) {
  const dir = path.join(tmp, String(Math.random()).slice(2));
  const log = createEventLog({ dir });
  log.readBack();
  const pane = { pane_id: 'pty1', state: 'turn_ended', since: '2026-12-30T10:00:00Z', model: 'opus-5.5', effort: 'high', tier: 1 };
  const adapter = createClaudeAdapter({
    log, records: [], launch: async () => ({ ok: true, pane_id: 'pty1' }), write: () => ({ ok: true }), status: () => pane,
    readReceipt: () => ({ state: 'ok', receipt }), mintSessionId: () => '00000000-0000-4000-8000-000000000001', isPaused: () => false,
  });
  await adapter.start({ task_id: 'task-a', lane_id: 'l1', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, repo: 'AgentCommandCenter' });
  const answer = await adapter.receipt('pty1');
  if (answer.receipt_state !== 'ok') throw new Error(JSON.stringify(answer));
  return createEventLog({ dir }).readBack().records;
}

async function main() {
  process.stdout.write('One report, two readers\n');
  {
    const pub = buildComment(RECEIPT);
    assert(pub.ok && pub.body.includes('File names are not checked') && !pub.body.includes('outside the folder'), 'the PR would get the title, without the details');
    const [report, first, second, ...more] = cards(await logged(RECEIPT));
    assert(report.attrs['data-entry'] === 'receipt' && !report.className.includes('mk-card-alert') && more.length === 0, 'the report\'s own card stays as it was, with one card more for each security finding');
    assert(first.textContent.includes('pty1: security finding, HIGH: File names are not checked') && first.textContent.includes(DETAIL), 'the conversation shows Blue title and details, read back from the log as after a restart');
    assert(first.className.includes('mk-card-alert') && /The details are only here/.test(first.textContent), 'on a red card that says they are only there');
    assert(/LOW: A second one\nThe worker gave no details\./.test(second.textContent), 'a finding without details says so');
    assert(![report, first, second].some((c) => c.textContent.includes('A slow loop')), 'an ordinary finding is left to the PR');
    assert(first.textContent.includes('<img src=x') && first.kids.every((k) => k.tag === 'p' && k.kids.length === 0), 'markup is shown as text');
  }
  process.stdout.write('Other reports\n');
  {
    const { pr_comment: _pr, ...plain } = RECEIPT; // eslint-disable-line no-unused-vars
    for (const r of [plain, { ...plain, pr_comment: { text: 'Review done.' } }]) {
      const all = cards(await logged(r));
      assert(all.length === 1 && !all[0].className.includes('mk-card-alert'), 'a report without a security finding looks as before');
    }
    const bad = cards([{ v: 1, seq: 1, at: '2026-12-30T10:00:00Z', kind: 'receipt', pane_id: 'pty1', receipt_state: 'ok', receipt: { ...plain, pr_comment: { findings: [{ security: true, title: 7 }, null, { title: 'PRIVATE' }] } } }]);
    assert(bad.filter((c) => /security finding, one Mako couldn't read/.test(c.textContent)).length === 3 && !bad.some((c) => c.textContent.includes('PRIVATE')), 'a finding Mako can\'t read is said, never dropped');
  }
}

main().catch((e) => { failed++; process.stderr.write(`  x FAIL: ${e && e.stack}\n`); }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nbrain-security-details: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
