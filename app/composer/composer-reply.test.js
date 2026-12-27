'use strict';

// S80 part 2c (f), second piece: the Composer pane's own replies reach the brain tab.
// reply-hook.js (the Composer pane's Stop hook) writes each turn's final message to the start
// folder's reply.json; composer-reply.js (main) reads it and appends one `message` record from
// `composer` to the event log, which brain-conversation.js already draws.

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const hook = require('./reply-hook');
const { createReplyWatch, MAX_REPLY_FILE_BYTES, CUT_NOTE } = require('./composer-reply');
const { createEventLog } = require('./event-log');
const conv = require('../renderer/brain-conversation');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

function tmpStart() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-reply-'));
  const dir = path.join(base, 'mako-composer-pane', 'start-ab12cd34');
  fs.mkdirSync(dir, { recursive: true });
  return { base, dir, file: path.join(dir, 'reply.json') };
}

test('isReplyFile takes only reply.json in a Composer start folder', () => {
  assert.equal(hook.isReplyFile('D:\\MakoData\\Mako\\mako-composer-pane\\start-ab12\\reply.json'), true);
  assert.equal(hook.isReplyFile('/srv/mako-data/Mako/mako-composer-pane/start-ab12/reply.json'), true);
  assert.equal(hook.isReplyFile('/srv/mako-data/Mako/mako-receipts/pty3.receipt.json'), false);
  assert.equal(hook.isReplyFile('relative/mako-composer-pane/start-ab12/reply.json'), false);
  assert.equal(hook.isReplyFile('/x/mako-composer-pane/start-ab12/../start-cd/reply.json'), false);
  assert.equal(hook.isReplyFile('/x/mako-composer-pane/start-ab12/reply.json\n'), false);
  assert.equal(hook.isReplyFile(undefined), false);
});

test('replyHookCommand quotes three plain absolute paths and refuses anything that could end the quoting', () => {
  const cmd = hook.replyHookCommand('/usr/bin/node', '/app/composer/reply-hook.js', '/u/mako-composer-pane/start-ab/reply.json');
  assert.equal(cmd, '"/usr/bin/node" "/app/composer/reply-hook.js" "/u/mako-composer-pane/start-ab/reply.json"');
  assert.throws(() => hook.replyHookCommand('/usr/bin/no"de', '/a/reply-hook.js', '/u/mako-composer-pane/start-ab/reply.json'), /plain absolute path/);
  assert.throws(() => hook.replyHookCommand('/usr/bin/node', '/a/%PATH%/reply-hook.js', '/u/mako-composer-pane/start-ab/reply.json'), /plain absolute path/);
  assert.throws(() => hook.replyHookCommand('/usr/bin/node', '/a/reply-hook.js', '/u/elsewhere/reply.json'), /reply file/);
  const s = hook.replyHookSettings(cmd);
  assert.deepEqual(s, { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd, timeout: 5 }] }] } });
});

test('the hook, run as Claude Code runs it, writes the turn\'s final message and nothing else from the payload', () => {
  const { base, file } = tmpStart();
  const payload = JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'Two lanes: docs and tests.', transcript_path: '/secret/t.jsonl', prompt: 'p' });
  const r = spawnSync(process.execPath, [path.join(__dirname, 'reply-hook.js'), file], { input: payload, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(rec).sort(), ['at', 'message', 'state', 'v']);
  assert.equal(rec.message, 'Two lanes: docs and tests.');
  assert.equal(rec.state, 'text');
  fs.rmSync(base, { recursive: true, force: true });
});

test('the hook writes nothing for a file outside a Composer start folder, and nothing for a non-Stop event', () => {
  const { base, dir } = tmpStart();
  const outside = path.join(base, 'reply.json');
  let r = spawnSync(process.execPath, [path.join(__dirname, 'reply-hook.js'), outside], { input: JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'x' }), encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(fs.existsSync(outside), false);
  const file = path.join(dir, 'reply.json');
  r = spawnSync(process.execPath, [path.join(__dirname, 'reply-hook.js'), file], { input: JSON.stringify({ hook_event_name: 'SubagentStop', last_assistant_message: 'x' }), encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(base, { recursive: true, force: true });
});

function openLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-reply-log-'));
  let t = Date.parse('2026-12-26T12:00:00.000Z');
  const log = createEventLog({ dir, fs, now: () => new Date(t += 1000), onProblem: () => {} });
  assert.equal(log.readBack().state, 'ok');
  return { dir, log };
}

function watchFor(file, log, logged) {
  return createReplyWatch({ fs, file: () => file, append: (e) => log.append(e), log: (l) => logged.push(l) });
}

test('a reply in the file becomes one message from the Composer in the event log, drawn as Mako\'s', () => {
  const { base, file } = tmpStart();
  const { dir, log } = openLog();
  const logged = [];
  const w = watchFor(file, log, logged);
  assert.equal(w.check(), 'none', 'no file yet: nothing');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.123Z', state: 'text', message: 'Plan ready: one lane.' });
  assert.equal(w.check(), 'appended');
  assert.equal(w.check(), 'same', 'the same reply is not added twice');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:09.456Z', state: 'text', message: 'Started lane docs.' });
  assert.equal(w.check(), 'appended');
  const back = createEventLog({ dir, fs, onProblem: () => {} }).readBack();
  const msgs = back.records.filter((r) => r.kind === 'message');
  assert.deepEqual(msgs.map((m) => [m.from, m.text]), [['composer', 'Plan ready: one lane.'], ['composer', 'Started lane docs.']]);
  const entries = conv.conversation(back.records, 0);
  assert.deepEqual(entries.map((e) => [e.type, e.from, e.text]), [['message', 'composer', 'Plan ready: one lane.'], ['message', 'composer', 'Started lane docs.']]);
  assert.deepEqual(logged, []);
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a reply over the record\'s 8000 characters is cut whole and says where the rest is', () => {
  const { base, file } = tmpStart();
  const { dir, log } = openLog();
  const w = watchFor(file, log, []);
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: `${'a'.repeat(7990)}😀${'b'.repeat(500)}` });
  assert.equal(w.check(), 'appended');
  const rec = createEventLog({ dir, fs, onProblem: () => {} }).readBack().records.find((r) => r.kind === 'message');
  assert.ok(rec.text.length <= 8000);
  assert.ok(rec.text.endsWith(CUT_NOTE));
  assert.ok(!/[\ud800-\udbff]$/.test(rec.text.slice(0, rec.text.length - CUT_NOTE.length)), 'no lone half of an emoji');
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a reply the hook could not hand over is drawn as a visible notice, never dropped', () => {
  const { base, file } = tmpStart();
  const { dir, log } = openLog();
  const w = watchFor(file, log, []);
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'oversize', bytes: 40000 });
  assert.equal(w.check(), 'appended');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:02.000Z', state: 'missing' });
  assert.equal(w.check(), 'appended');
  const texts = createEventLog({ dir, fs, onProblem: () => {} }).readBack().records.filter((r) => r.kind === 'message').map((r) => r.text);
  assert.match(texts[0], /over 16 KiB.*raw terminal/);
  assert.match(texts[1], /no final message.*raw terminal/);
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a damaged or oversized reply file is named in Logs once and drawn as a notice', () => {
  const { base, file } = tmpStart();
  const { dir, log } = openLog();
  const logged = [];
  const w = watchFor(file, log, logged);
  fs.writeFileSync(file, '{not json');
  assert.equal(w.check(), 'appended');
  assert.equal(w.check(), 'same');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /reply could not be read/);
  fs.writeFileSync(file, 'x'.repeat(MAX_REPLY_FILE_BYTES + 1));
  assert.equal(w.check(), 'appended');
  assert.equal(logged.length, 2);
  const texts = createEventLog({ dir, fs, onProblem: () => {} }).readBack().records.filter((r) => r.kind === 'message').map((r) => r.text);
  assert.equal(texts.length, 2);
  for (const t of texts) assert.match(t, /could not be read.*raw terminal/);
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an event log that refuses the record is named in Logs, and the reply is tried again next time', () => {
  const { base, file } = tmpStart();
  const logged = [];
  let refuse = true;
  const appended = [];
  const w = createReplyWatch({ fs, file: () => file, append: (e) => { if (refuse) return { ok: false, reason: 'the event log is not open' }; appended.push(e); return { ok: true }; }, log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'hello' });
  assert.equal(w.check(), 'refused');
  assert.match(logged[0], /not added to the conversation.*not open/);
  assert.ok(!logged[0].includes('hello'), 'the reply\'s words never reach Logs');
  refuse = false;
  assert.equal(w.check(), 'appended');
  assert.deepEqual(appended, [{ kind: 'message', from: 'composer', text: 'hello' }]);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a refused reply is kept until the event log takes it, even when the next turn writes over the file (Codex P2 on c767262)', () => {
  const { base, file } = tmpStart();
  const logged = [];
  let refuse = true;
  const appended = [];
  const w = createReplyWatch({ fs, file: () => file, append: (e) => { if (refuse) return { ok: false, reason: 'the event log is not open' }; appended.push(e.text); return { ok: true }; }, log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'first reply' });
  assert.equal(w.check(), 'refused');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:02.000Z', state: 'text', message: 'second reply' });
  assert.equal(w.check(), 'refused', 'still refused: both wait');
  refuse = false;
  assert.equal(w.check(), 'appended');
  assert.deepEqual(appended, ['first reply', 'second reply'], 'both replies reach the conversation, in order, once each');
  assert.equal(w.check(), 'same');
  assert.deepEqual(appended, ['first reply', 'second reply']);
  assert.ok(!logged.some((l) => l.includes('first reply') || l.includes('second reply')), 'the reply\'s words never reach Logs');
  fs.rmSync(base, { recursive: true, force: true });
});

test('an ended pane\'s last read says each reply still waiting is lost', () => {
  const { base, file } = tmpStart();
  const logged = [];
  const w = createReplyWatch({ fs, file: () => file, append: () => ({ ok: false, reason: 'the event log is not open' }), log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'first reply' });
  assert.equal(w.check(), 'refused');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:02.000Z', state: 'text', message: 'second reply' });
  assert.equal(w.ended(file), 'refused');
  assert.equal(logged.filter((l) => /was lost/.test(l)).length, 2, 'both waiting replies are named as lost');
  fs.rmSync(base, { recursive: true, force: true });
});

test('a read that fails for a moment (EBUSY) is named once and tried again, so the real reply still arrives', () => {
  const { base, file } = tmpStart();
  const logged = [];
  const appended = [];
  let busy = 1;
  const flaky = { statSync: fs.statSync, readFileSync: (...a) => { if (busy > 0) { busy -= 1; const e = new Error('resource busy or locked'); e.code = 'EBUSY'; throw e; } return fs.readFileSync(...a); } };
  const w = createReplyWatch({ fs: flaky, file: () => file, append: (e) => { appended.push(e.text); return { ok: true }; }, log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'the real reply' });
  assert.equal(w.check(), 'none', 'a busy file is not called damaged');
  assert.deepEqual(appended, [], 'no "could not be read" notice for a file that is only busy');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /EBUSY/);
  assert.equal(w.check(), 'appended');
  assert.deepEqual(appended, ['the real reply']);
  // On an ended pane's last read there is no next check: a busy file is said to be lost.
  busy = 1;
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:02.000Z', state: 'text', message: 'gone with the pane' });
  assert.equal(w.ended(file), 'none');
  assert.match(logged[logged.length - 1], /last reply was lost.*EBUSY.*raw terminal/);
  fs.rmSync(base, { recursive: true, force: true });
});

test('an event log that keeps refusing is named in Logs once per reason, not at every tick', () => {
  const { base, file } = tmpStart();
  const logged = [];
  let reason = 'the event log is not open';
  const w = createReplyWatch({ fs, file: () => file, append: () => ({ ok: false, reason }), log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'hello' });
  for (let i = 0; i < 3; i++) assert.equal(w.check(), 'refused');
  assert.equal(logged.length, 1);
  reason = 'disk full';
  assert.equal(w.check(), 'refused');
  assert.equal(logged.length, 2);
  assert.match(logged[1], /disk full/);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a pane that ends: its last reply is read once more, and one the event log refuses is said to be lost', () => {
  const { base, file } = tmpStart();
  const logged = [];
  let refuse = true;
  const appended = [];
  const w = createReplyWatch({ fs, file: () => null, append: (e) => { if (refuse) return { ok: false, reason: 'the event log is not open' }; appended.push(e.text); return { ok: true }; }, log: (l) => logged.push(l) });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'last words' });
  assert.equal(w.ended(file), 'refused');
  const lost = logged.find((l) => /last reply was lost/.test(l));
  assert.ok(lost && /raw terminal/.test(lost), 'Logs says the ended pane\'s last reply was lost and where it still is');
  assert.ok(!logged.some((l) => /tried again/.test(l)), 'and never promises a retry that will not come');
  assert.ok(!logged.some((l) => l.includes('last words')), 'the reply\'s words never reach Logs');
  refuse = false;
  assert.equal(w.ended(file), 'appended', 'the file was forgotten, so a later end reads it fresh');
  assert.deepEqual(appended, ['last words']);
  fs.rmSync(base, { recursive: true, force: true });
});

test('the notices for a non-text final message and an unknown state', () => {
  const { base, file } = tmpStart();
  const texts = [];
  const w = createReplyWatch({ fs, file: () => file, append: (e) => { texts.push(e.text); return { ok: true }; }, log: () => {} });
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'not_text' });
  assert.equal(w.check(), 'appended');
  hook.writeRecord(fs, file, { v: 1, at: '2026-12-26T12:00:02.000Z', state: 'dancing' });
  assert.equal(w.check(), 'appended');
  assert.match(texts[0], /was not text.*raw terminal/);
  assert.match(texts[1], /could not be read.*raw terminal/);
  fs.rmSync(base, { recursive: true, force: true });
});

test('the hook command, run through a shell as Claude Code runs it, from a folder with a space', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mako reply '));
  const dir = path.join(base, 'Mako Data', 'mako-composer-pane', 'start-ab12cd34');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'reply.json');
  const cmd = hook.replyHookCommand(process.execPath, path.join(__dirname, 'reply-hook.js'), file);
  const r = spawnSync(cmd, { shell: true, input: JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'through the shell' }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).message, 'through the shell');
  // Windows paths with spaces and brackets are taken as they are.
  const win = hook.replyHookCommand('C:\\Program Files (x86)\\nodejs\\node.exe', 'C:\\Program Files\\Mako\\resources\\app\\composer\\reply-hook.js', 'C:\\Users\\Blue Name\\AppData\\Roaming\\Mako\\mako-composer-pane\\start-ab12\\reply.json');
  assert.equal(win, '"C:\\Program Files (x86)\\nodejs\\node.exe" "C:\\Program Files\\Mako\\resources\\app\\composer\\reply-hook.js" "C:\\Users\\Blue Name\\AppData\\Roaming\\Mako\\mako-composer-pane\\start-ab12\\reply.json"');
  fs.rmSync(base, { recursive: true, force: true });
});

test('no Composer pane running: the watch reads nothing; a new start folder starts fresh', () => {
  const a = tmpStart();
  const b = tmpStart();
  let current = null;
  const appended = [];
  const w = createReplyWatch({ fs, file: () => current, append: (e) => { appended.push(e.text); return { ok: true }; }, log: () => {} });
  assert.equal(w.check(), 'none');
  current = a.file;
  hook.writeRecord(fs, a.file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'first pane' });
  assert.equal(w.check(), 'appended');
  current = b.file;
  // The restarted pane's first reply may carry the same time to the millisecond: it is still new.
  hook.writeRecord(fs, b.file, { v: 1, at: '2026-12-26T12:00:01.000Z', state: 'text', message: 'second pane' });
  assert.equal(w.check(), 'appended');
  // A last read of an ended pane's file (the host calls it before the folder goes).
  hook.writeRecord(fs, a.file, { v: 1, at: '2026-12-26T12:00:05.000Z', state: 'text', message: 'last words of the first' });
  assert.equal(w.check(a.file), 'appended');
  assert.deepEqual(appended, ['first pane', 'second pane', 'last words of the first']);
  for (const s of [a, b]) fs.rmSync(s.base, { recursive: true, force: true });
});

test('main.js wires it: one watch on the running pane\'s file, a tick, and a last read when a pane ends', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal((main.match(/createReplyWatch\(\{/g) || []).length, 1);
  assert.match(main, /file: \(\) => composerPaneHost\.replyFile\(\)/);
  assert.match(main, /composerRecovery\.log\.append\(event\)/);
  assert.match(main, /replyEnded: \(id, file\) => \{ composerReplies\.ended\(file\); \}/);
  assert.match(main, /setInterval\(\(\) => \{ composerReplies\.check\(\); \}, COMPOSER_REPLY_TICK_MS\)\.unref\(\);/);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { failed += 1; process.stdout.write(`  x FAIL: ${name}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}\n`); }
  }
  process.stdout.write(`\ncomposer-reply: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
