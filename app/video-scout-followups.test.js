'use strict';

const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { analyzeVideo } = require('./claude-video-scout');
const { createClaudeVideoScoutIpc } = require('./claude-video-scout-ipc');
const { REQUIRED_SECTIONS, runVideoScout } = require('../scripts/gemini-video-sdk');

const url = 'https://youtu.be/fixture';
const success = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
let passed = 0;
let failed = 0;
function check(name, run) {
  test(name, async (t) => {
    try { await run(t); passed++; }
    catch (error) { failed++; throw error; }
  });
}
after(() => console.log(`video-scout-followups: ${passed} passed, ${failed} failed`));

function newScout(analyze, send = () => {}) {
  const scout = createClaudeVideoScoutIpc({
    analyze, trustedSenderGate: { assess: () => ({ ok: true }) }, validateVideoUrl: () => url, log: () => {},
    transcriptTimeoutMs: () => 5, confirmTimeoutMs: 5,
  });
  return { scout, event: { sender: { send } }, request: { id: 'pty1', url } };
}

for (const [kind, message] of [
  ['transcribe', 'Local Whisper transcription timed out.'],
  ['confirm', 'No answer to the estimate within 30 minutes. Nothing was sent to Claude.'],
]) {
  check(`reports a ${kind} timeout and releases the job`, async (t) => {
    const sent = [];
    let analysisCalls = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { scout, event, request } = newScout(async (api) => {
      if (analysisCalls++ !== 0) return 'Second report';
      return kind === 'confirm' ? api.confirm('Estimate') : api.transcribe(Buffer.alloc(2), { durationSeconds: 1 });
    }, (_channel, payload) => sent.push(payload));
    const run = scout.run(event, request);
    await Promise.resolve();
    t.mock.timers.tick(5);
    const result = await Promise.race([run, new Promise((resolve) => setImmediate(() => resolve(null)))]);
    if (!result) scout.cancel(event, request.id);
    await run;
    assert.deepEqual(result, { ok: false, error: message });
    assert.equal(sent.length, 1);
    assert.deepEqual(await scout.run(event, request), { ok: true, report: 'Second report' });
  });
}

for (const code of [0, 1]) check(`uses the download filter refusal for yt-dlp stdout (exit ${code})`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'scout-followups-'));
  try {
    const calls = [];
    await assert.rejects(analyzeVideo({
      url, tempRoot: root, baseEnv: {}, signal: new AbortController().signal,
      verifyPolicy: () => ({ ok: true }), locate: (name) => name, progress: () => {},
      run: async (exe, args) => {
        if (exe === 'claude' && args.includes('--version')) return { code: 0, stdout: '2.1.358 (Claude Code)', stderr: '' };
        calls.push(exe);
        if (exe === 'claude' && args.includes('auth')) {
          return success({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' });
        }
        assert.equal(exe, 'yt-dlp');
        if (args.includes('--simulate')) return success({ duration: 30 });
        return { code, stdout: '[download] fixture does not pass filter, skipping', stderr: '' };
      },
    }), /livestream or longer than the longest-video setting/);
    assert.deepEqual(calls, ['claude', 'yt-dlp', 'yt-dlp']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const modelOutput = [
  ['ANSI CSI', 'before\x1b[38:2::12:34:56mcolor\x1b[0m\x9b2J after', 'beforecolor after'],
  ['OSC links', '\x1b]8;;https://fixture.invalid\x1b\\label\x1b]8;;\x07', 'label'],
  ['C1 OSC and string controls', '\x9d8;;hidden\x9clabel\x1bPignored\x1b\\ and text', 'label and text'],
  ['bidi controls', 'plain\u061c\u200e\u200f\u202e\u202c\u2067\u2069\n\tשלום', 'plain\n\tשלום'],
];
for (const [name, input, clean] of modelOutput) {
  check(`cleans ${name} from Claude's IPC report and the Gemini SDK's pane output`, async () => {
    const { scout, event, request } = newScout(async () => input);
    const claude = await scout.run(event, request);
    const gemini = await sdk([], input);
    assert.deepEqual([claude, gemini.code, gemini.lines.find((line) => line.startsWith('\n'))],
      [{ ok: true, report: clean }, 0, `\n${REQUIRED_SECTIONS.join('\n')}\n${clean}\n`]);
  });
}

check('refuses a Claude report that is empty once cleaned, and releases the job', async () => {
  let calls = 0;
  const { scout, event, request } = newScout(async () => (calls++ === 0 ? '\x1b[0m\u202e\r' : 'Second report'));
  assert.deepEqual(await scout.run(event, request), { ok: false, error: 'Claude Code did not return readable analysis text.' });
  assert.deepEqual(await scout.run(event, request), { ok: true, report: 'Second report' });
});

async function sdk(extraArgs, text, source = url) {
  const lines = [];
  const errors = [];
  let calls = 0;
  const report = [...REQUIRED_SECTIONS, text].join('\n');
  const code = await runVideoScout([
    '--url', source, '--prompt-text', 'Describe the video.', '--diagnostic-dir', tmpdir(), ...extraArgs,
  ], {
    env: { GEMINI_API_KEY: 'fixture' },
    log: (line) => lines.push(line),
    logError: (line) => errors.push(line),
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => ({
        candidates: [{ content: { parts: [{ text: report }] }, finishReason: 'STOP' }],
      }) };
    },
  });
  return { code, lines, errors, calls };
}

for (const [name, args, source, reason] of [
  ['a URL outside YouTube', [], 'https://vimeo.com/123', /--url.*YouTube/i],
  ['an invalid media resolution', ['--media-resolution', 'wrong'], url, /--media-resolution/],
  ['an invalid model ID', ['--model', 'invalid/model'], url, /--model/],
  ['an unknown option', ['--unknown'], url, /unknown.*--unknown/i],
  ['an option with no value', ['--model'], url, /--model.*value/i],
]) {
  check(`refuses ${name} before the SDK submits anything`, async () => {
    const { code, errors, calls } = await sdk(args, 'Fixture report.', source);
    assert.equal(code, 1);
    assert.match(errors.join('\n'), reason);
    assert.equal(calls, 0);
  });
}
