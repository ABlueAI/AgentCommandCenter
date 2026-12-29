'use strict';

// Item 3e (2026-12-25): a Claude Video Scout run that reached Claude is saved as a Video Scout run,
// so the Library lists it; one stopped before the estimate's "Send to Claude" is not; a save that
// fails says so in the pane and in the Logs tab. The PowerShell side is tested in
// scripts/save-claude-video-scout-run.Tests.ps1.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { after, test: runTest } = require('node:test');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`claude-video-scout-save: ${passed} passed, ${failed} failed\n`));

const { createClaudeVideoScoutIpc } = require('./claude-video-scout-ipc');
const { createClaudeVideoRunSaver, reasonText } = require('./claude-video-scout-save');
const { ScoutError } = require('./claude-video-scout');

const request = { id: 'pty1', url: 'https://example.invalid/video' };
const RUN_ID = 'run-20261225-101500-123-4242-abcdef01';

function fixture(analyze, { saveRun = async () => ({ ok: true }) } = {}) {
  const logs = [];
  const saved = [];
  const sender = { sender: { send: () => {} } };
  const ipc = createClaudeVideoScoutIpc({
    trustedSenderGate: { assess: (event) => ({ ok: event === sender, reason: 'fixture-sender' }) },
    validateVideoUrl: (url) => url,
    analyze,
    log: (message) => logs.push(message),
    logCause: () => {},
    saveRun: async (record) => { saved.push(record); return saveRun(record); },
    newRunId: () => RUN_ID,
    now: () => new Date('2026-12-25T10:15:00.123Z'),
  });
  return { ipc, sender, logs, saved };
}

async function runAccepted(t, finish, opts = {}) {
  let resolveConfirm;
  const confirmed = new Promise((resolve) => { resolveConfirm = resolve; });
  const analyze = async ({ confirm, info }) => {
    if (opts.title !== null) info({ title: opts.title ?? 'Fixture title' });
    const pending = confirm('estimate');
    resolveConfirm();
    const answer = await pending;
    if (answer !== true) throw new ScoutError('Cancelled at the estimate. Nothing was sent to Claude.');
    return finish();
  };
  const f = fixture(analyze, opts);
  t.after(() => f.ipc.shutdown());
  const sent = [];
  f.sender.sender.send = (channel, payload) => sent.push(payload);
  const running = f.ipc.run(f.sender, request);
  await confirmed;
  const pendingEvent = sent.find((payload) => payload.estimate);
  assert.equal(f.ipc.confirm(f.sender, { id: pendingEvent.id, token: pendingEvent.token, proceed: opts.proceed ?? true }).ok, true);
  return { ...f, result: await running };
}

test('a finished run is saved as completed with its report, URL, title and start time', async (t) => {
  const { result, saved, logs } = await runAccepted(t, () => 'The report.');
  assert.deepEqual(result, { ok: true, report: 'The report.', saved: { ok: true } });
  assert.deepEqual(saved, [{
    runId: RUN_ID, url: 'https://example.invalid/video', title: 'Fixture title', startedAt: '2026-12-25T10:15:00.123Z',
    outcome: 'completed', report: 'The report.', reason: null,
  }]);
  assert.deepEqual(logs, []);
});

test('a run that failed after the estimate is saved as an error with its reason, and its finished parts come back', async (t) => {
  const { result, saved } = await runAccepted(t, () => {
    const err = new ScoutError('Claude Code refused part 3.');
    err.partial = 'Incomplete report: Parts 1 to 2 of 3 finished.\n\n## Part 1 of 3\n\nnotes';
    throw err;
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Claude Code refused part 3.');
  assert.match(result.partial, /^Incomplete report: Parts 1 to 2 of 3 finished\./);
  assert.deepEqual(result.saved, { ok: true });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'error');
  assert.equal(saved[0].report, null);
  assert.equal(saved[0].reason, 'Claude Code refused part 3. The finished parts were shown in the Video Scout pane, not saved.');
});

test('a failure with no finished parts is saved with its reason alone and returns no partial', async (t) => {
  const { result, saved } = await runAccepted(t, () => { throw new ScoutError('Claude Code returned nothing.'); });
  assert.equal(result.partial, undefined);
  assert.equal(saved[0].reason, 'Claude Code returned nothing.');
  assert.equal(saved[0].title, 'Fixture title');
});

test('a run with no title is saved with a null title', async (t) => {
  const { saved } = await runAccepted(t, () => 'Report.', { title: null });
  assert.equal(saved[0].title, null);
});

test('a run cancelled at the estimate is not saved: nothing went to Claude', async (t) => {
  const { result, saved } = await runAccepted(t, () => 'never', { proceed: false });
  assert.equal(result.ok, false);
  assert.equal(result.saved, undefined);
  assert.deepEqual(saved, []);
});

test('a run refused before the estimate is not saved', async (t) => {
  const f = fixture(async () => { throw new ScoutError('yt-dlp is missing.'); });
  const result = await f.ipc.run(f.sender, request);
  assert.deepEqual(result, { ok: false, error: 'yt-dlp is missing.' });
  assert.deepEqual(f.saved, []);
});

test('a failed save keeps the report, says why in the result and logs it', async (t) => {
  const { result, logs } = await runAccepted(t, () => 'The report.', {
    saveRun: async () => ({ ok: false, error: 'Mako could not write the run record in the Video Scout folder.' }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.report, 'The report.');
  assert.deepEqual(result.saved, { ok: false, error: 'Mako could not write the run record in the Video Scout folder.' });
  assert.deepEqual(logs, ['Claude Video Scout: the run was not saved to the Library: Mako could not write the run record in the Video Scout folder.']);
});

test('a save that throws or answers nothing is reported, never taken as saved', async (t) => {
  const thrown = await runAccepted(t, () => 'R.', { saveRun: async () => { throw new Error('boom'); } });
  assert.equal(thrown.result.saved.ok, false);
  assert.match(thrown.result.saved.error, /could not start the Library save \(Error\)/);
  const empty = await runAccepted(t, () => 'R.', { saveRun: async () => undefined });
  assert.deepEqual(empty.result.saved, { ok: false, error: 'the save gave no answer.' });
});

test('a run ID that can\'t be made is a failed save, never a lost report', async (t) => {
  let resolveConfirm;
  const confirmed = new Promise((resolve) => { resolveConfirm = resolve; });
  const sent = [];
  const logs = [];
  const sender = { sender: { send: (channel, payload) => sent.push(payload) } };
  const ipc = createClaudeVideoScoutIpc({
    trustedSenderGate: { assess: (event) => ({ ok: event === sender }) }, validateVideoUrl: (url) => url,
    analyze: async ({ confirm }) => { const p = confirm('e'); resolveConfirm(); await p; return 'The report.'; },
    log: (m) => logs.push(m), logCause: () => {},
    saveRun: async () => assert.fail('no save without a run ID'),
    newRunId: () => { throw new Error('bad pid'); },
  });
  t.after(() => ipc.shutdown());
  const running = ipc.run(sender, request);
  await confirmed;
  const pending = sent.find((p) => p.estimate);
  ipc.confirm(sender, { id: pending.id, token: pending.token, proceed: true });
  const result = await running;
  assert.equal(result.ok, true);
  assert.equal(result.report, 'The report.');
  assert.equal(result.saved.ok, false);
  assert.match(result.saved.error, /could not start the Library save/);
  assert.equal(logs.length, 1);
});

test('finished parts lost to a closed window are recorded as lost, not as shown', async (t) => {
  let resolveConfirm;
  const confirmed = new Promise((resolve) => { resolveConfirm = resolve; });
  const saved = [];
  const sent = [];
  const sender = { sender: { send: (channel, payload) => sent.push(payload) } };
  const ipc = createClaudeVideoScoutIpc({
    trustedSenderGate: { assess: (event) => ({ ok: event === sender }) }, validateVideoUrl: (url) => url,
    analyze: async ({ confirm, signal }) => {
      const p = confirm('e'); resolveConfirm(); await p;
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      const err = new ScoutError('Claude Video Scout was cancelled.');
      err.partial = 'Incomplete report: Part 1 of 2 finished.';
      throw err;
    },
    log: () => {}, logCause: () => {},
    saveRun: async (record) => { saved.push(record); return { ok: true }; },
    newRunId: () => RUN_ID,
  });
  const running = ipc.run(sender, request);
  await confirmed;
  const pending = sent.find((p) => p.estimate);
  ipc.confirm(sender, { id: pending.id, token: pending.token, proceed: true });
  await new Promise(setImmediate);
  await ipc.shutdown();
  await running;
  assert.equal(saved.length, 1);
  assert.match(saved[0].reason, /finished parts were lost: Mako's window closed or reloaded before they could be shown/);
  assert.doesNotMatch(saved[0].reason, /were shown/);
});

// ---- the saver module: what it hands PowerShell, and how it reads the answer ----

function fakeExecFile(answer) {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    const child = new EventEmitter();
    let input = '';
    child.stdin = new EventEmitter();
    child.stdin.end = (data) => {
      input += data;
      calls.push({ file, args, options, input });
      setImmediate(() => callback(answer.error ?? null, Buffer.from(answer.stdout ?? '', 'utf8')));
    };
    return child;
  };
  return { execFile, calls };
}

const record = {
  runId: RUN_ID, url: 'https://example.invalid/video', title: 'T', startedAt: '2026-12-25T10:15:00.123Z',
  outcome: 'completed', report: 'Report text', reason: null,
};

function saver(answer) {
  const fake = fakeExecFile(answer);
  const save = createClaudeVideoRunSaver({
    execFile: fake.execFile, powershellPath: () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    scriptPath: 'C:\\Mako\\scripts\\save-claude-video-scout-run.ps1', runRoot: 'D:\\Gemini_Video_Review\\downloads',
  });
  return { save, calls: fake.calls };
}

test('the saver passes only the run root and run ID as arguments, and the facts as JSON on stdin', async () => {
  const { save, calls } = saver({ stdout: JSON.stringify({ ok: true, runId: RUN_ID }) });
  assert.deepEqual(await save(record), { ok: true, runId: RUN_ID });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\Mako\\scripts\\save-claude-video-scout-run.ps1',
    '-RunRoot', 'D:\\Gemini_Video_Review\\downloads', '-RunId', RUN_ID,
  ]);
  assert.ok(!calls[0].args.some((arg) => arg.includes('example.invalid') || arg.includes('Report text')), 'no run fact on the command line');
  assert.deepEqual(JSON.parse(calls[0].input), {
    url: 'https://example.invalid/video', title: 'T', startedAt: '2026-12-25T10:15:00.123Z',
    outcome: 'completed', report: 'Report text', reason: null,
  });
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(calls[0].options.timeout > 0);
  assert.equal(calls[0].options.shell, undefined);
});

test('the saver turns the script\'s refusal constant into plain words', async () => {
  const { save } = saver({ stdout: JSON.stringify({ ok: false, reason: 'report-too-large' }), error: Object.assign(new Error('x'), { code: 1 }) });
  assert.deepEqual(await save(record), { ok: false, error: 'the report is larger than the Library reads (4 MiB).' });
  assert.equal(reasonText('something-new'), 'the save script gave an unknown answer.');
});

test('the saver reports a timeout, a missing PowerShell and an empty answer, never success', async () => {
  assert.match((await saver({ error: Object.assign(new Error('t'), { killed: true }) }).save(record)).error, /did not finish within 30 seconds/);
  assert.equal((await saver({ error: Object.assign(new Error('n'), { code: 'ENOENT' }) }).save(record)).error, 'Windows PowerShell could not be started.');
  assert.equal((await saver({ stdout: '' }).save(record)).error, 'the save script gave no answer.');
  assert.equal((await saver({ stdout: '', error: Object.assign(new Error('x'), { code: 3 }) }).save(record)).error,
    'the save script exited with code 3 and gave no answer.');
  // ok:true with a failed exit is not trusted.
  assert.equal((await saver({ stdout: JSON.stringify({ ok: true }), error: Object.assign(new Error('e'), { code: 1 }) }).save(record)).ok, false);
});

test('the saver reports a PowerShell that cannot be launched', async () => {
  const save = createClaudeVideoRunSaver({
    execFile: () => { throw new Error('helper-path-invalid'); }, powershellPath: () => 'x', scriptPath: 's', runRoot: 'r',
  });
  assert.deepEqual(await save(record), { ok: false, error: 'Windows PowerShell could not be started (helper-path-invalid).' });
});

test('every refusal the PowerShell script can give has plain words here', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'save-claude-video-scout-run.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const reasons = new Set([...script.matchAll(/Stop-ClaudeRunSave '([a-z-]+)'/g)].map((m) => m[1]));
  reasons.add('internal-error');
  assert.ok(reasons.size >= 10, 'the script\'s refusals were found');
  for (const reason of reasons) assert.notEqual(reasonText(reason), 'the save script gave an unknown answer.', reason);
});

test('main wires the saver to the Library\'s own run root and a main-issued run ID', () => {
  // Normalised: a Windows checkout has CRLF line endings (.gitattributes text=auto).
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const block = main.slice(main.indexOf('const claudeScout = createClaudeVideoScoutIpc({'));
  const wiring = block.slice(0, block.indexOf('});\n') + 4);
  assert.match(wiring, /saveRun: createClaudeVideoRunSaver\(\{/);
  assert.match(wiring, /runRoot: VIDEO_SCOUT_RUN_ROOT/);
  assert.match(wiring, /scriptPath: CLAUDE_VIDEO_SAVE_SCRIPT/);
  assert.match(wiring, /newRunId: \(\) => generateRunId\(\)/);
  assert.match(main, /const CLAUDE_VIDEO_SAVE_SCRIPT = path\.join\(SCRIPTS_DIR, 'save-claude-video-scout-run\.ps1'\);/);
});

test('the pane shows the finished parts and whether the run reached the Library', () => {
  const app = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const fn = app.slice(app.indexOf('async function runClaudeVideoInPane('), app.indexOf('async function handleClaudeVideoEvent('));
  assert.match(fn, /result\.partial/);
  assert.match(fn, /'Saved to the Library\.'/);
  assert.match(fn, /Not saved to the Library: \$\{result\.saved\.error\}/);
  const html = fs.readFileSync(path.join(__dirname, 'renderer', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(html, /<option value="claude">claude<\/option>/, 'the Library can filter Claude runs');
});
