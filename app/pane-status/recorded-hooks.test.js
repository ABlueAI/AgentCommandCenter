'use strict';
// Run: node app/pane-status/recorded-hooks.test.js
//
// S74: what a REAL Claude Code sends to its hooks, played through Mako's pane status, and the word on
// the pane's badge checked after every message. The messages are fixtures/claude-hooks-recorded.json,
// recorded on Claude Code 2.1.358 (the file names its version) with every path, id and word replaced.
// To record them again: node scripts/record-claude-hooks.js, in a Claude Code cloud session.
//
// Real here: the messages, the hook command Mako installs (cmd.exe, the shim, Electron as node, the
// reporter), the named pipe, the registry and the badge's wording. Off Windows there is no cmd.exe, so
// node starts the reporter directly; CI runs it on Windows. Not covered: Claude Code itself starting
// the hook on Windows, and the badge drawn on screen.
//
// Three breaks are planted, and each must be seen at exactly the messages it spoils.

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const protocol = require('./pane-status-protocol');
const shim = require('./pane-status-runtime-shim');
const { buildHookEntry } = require('./pane-status-settings-doc');
const { createPaneStatusRegistry } = require('./pane-status-registry');
const { createPaneStatusPipe, buildPipeName } = require('./pane-status-pipe');
const version = require('./pane-status-version');
const { describeView } = require('../renderer/pane-status-badge').createPaneStatusBadge({});
const { clean } = require('../../scripts/record-claude-hooks');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// What Blue should read on the badge after each message. Written by hand from what is happening in the
// pane, never from the code under test.
const EXPECTED = {
  worked: [
    ['SessionStart', 'idle', 'Claude Code has started'],
    ['UserPromptSubmit', 'working', 'the prompt was sent'],
    ['PreToolUse', 'working', 'it starts the first command'],
    ['PostToolUse', 'working', 'the first command ended, the turn goes on'],
    ['PreToolUse', 'working', 'it wants the second command'],
    ['Notification', 'needs you', 'it asks for permission'],
    // Accepted cost, pane-status-freshness.js: an answered question stays "needs you" until the turn moves on.
    ['PostToolUse', 'needs you', 'allowed, and the command ended'],
    ['Stop', 'turn ended', 'the turn ended'],
    ['Notification', 'needs you', 'a minute later it reminds that it is waiting'],
    ['SessionEnd', 'exited', '/exit'],
  ],
  failed: [
    ['SessionStart', 'idle', 'Claude Code has started'],
    ['UserPromptSubmit', 'working', 'the prompt was sent'],
    ['StopFailure', 'failed', 'the turn failed on an error from the service'],
    ['SessionEnd', 'exited', '/exit'],
  ],
};

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-hooks-recorded.json'), 'utf8'));
const claudeVersion = version.parseVersion(recorded.claudeCode);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-hooks-'));
const isWindows = process.platform === 'win32';

/** The command Mako installs as the hook, around a copy of the reporter. `edit` plants a break in the copy. */
function installReporter(name, edit) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  for (const file of ['pane-status-reporter.js', 'pane-status-protocol.js']) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    const text = edit ? edit(file, source) : source;
    fs.writeFileSync(path.join(dir, file), text);
  }
  const reporter = path.join(dir, 'pane-status-reporter.js');
  if (!isWindows) return { command: process.execPath, args: [reporter] };
  const shimPath = path.join(dir, 'pane-status-reporter.cmd');
  fs.writeFileSync(shimPath, shim.buildShimContent(require('electron'), reporter));
  return buildHookEntry({ cmdExe: shim.resolveCmdExe(), shimPath });
}

function runHook(hook, env, message) {
  return new Promise((resolve, reject) => {
    const clear = { ...process.env, ...env };
    delete clear.ELECTRON_RUN_AS_NODE;
    const child = spawn(hook.command, hook.args, { env: clear, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.stdin.on('error', () => { /* it left early; the badge check below shows it */ });
    const timer = setTimeout(() => { child.kill(); reject(new Error('the hook did not end in 20 s')); }, 20000);
    child.on('error', reject);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    child.stdin.end(`${JSON.stringify(message)}\n`);
  });
}

/** Play one session into one of two open panes. Returns the badge after each message, and what crossed the pipe. */
async function play(hook, messages) {
  const registry = createPaneStatusRegistry({
    randomToken: () => crypto.randomBytes(protocol.TOKEN_BYTES).toString('hex'),
    crypto,
    isVersionSupported: () => version.isVersionSupported(claudeVersion),
  });
  registry.setOverrideReason(null); // status is set up
  const wire = [];
  const tapped = {
    createServer: (onSocket) => net.createServer((s) => { s.on('data', (d) => wire.push(d.toString('utf8'))); onSocket(s); }),
  };
  const pipeName = buildPipeName(crypto.randomBytes(8).toString('hex'));
  const pipe = createPaneStatusPipe({ net: tapped, registry, pipeName });
  const started = await pipe.start();
  if (!started.ok) throw new Error(`the pipe did not start: ${started.error}`);
  const { token } = registry.enroll('pty1');
  registry.enroll('pty2');
  const badges = [], other = [], hooks = [];
  try {
    for (const message of messages) {
      const before = pipe.metrics().connections;
      hooks.push(await runHook(hook, { BLUE_HELM_PANE_STATUS_PIPE: pipeName, BLUE_HELM_PANE_STATUS_PANE_REF: token }, message));
      // The reporter has gone; give its line up to a second to be read here.
      const end = Date.now() + 1000;
      const seen = () => { const m = pipe.metrics(); return m.connections > before && m.live === 0; };
      while (Date.now() < end && !seen()) await new Promise((r) => setTimeout(r, 10));
      badges.push(describeView(registry.viewFor('pty1')).label);
      other.push(describeView(registry.viewFor('pty2')).label);
    }
  } finally { pipe.stop(); }
  return { badges, other, hooks, wire, connections: pipe.metrics().connections };
}

// '' when every hook ended with 0 and printed nothing; otherwise the first that didn't.
const quiet = (r) => { const i = r.hooks.findIndex((h) => h.code !== 0 || h.out !== ''); return i < 0 ? '' : `; message ${i + 1}: code ${r.hooks[i].code}, printed ${JSON.stringify(r.hooks[i].out.slice(0, 500))}`; };
const wrongAt = (name, badges) => EXPECTED[name].map(([, want], i) => (badges[i] === want ? null : i)).filter((i) => i !== null).join();

(async () => {
  try {
    if (!isWindows) process.chdir(root); // off Windows a pipe name is a file name
    assert(claudeVersion !== null && version.isVersionSupported(claudeVersion), `recorded on Claude Code ${claudeVersion}, a version Mako shows status for`);
    const all = Object.values(recorded.sessions).flat();
    assert(protocol.ALLOWED_EVENTS.every((e) => all.some((m) => m.hook_event_name === e)), 'every message Mako listens for was recorded');
    // Judged against words written out here, not by clean() itself, which made the recording.
    const FIXED = new Set([...protocol.ALLOWED_EVENTS, '', 'startup', 'default', 'Bash', 'medium', 'high', 'permission_prompt', 'idle_prompt', 'server_error', 'prompt_input_exit']);
    const strings = [];
    JSON.stringify(all, (k, v) => { if (typeof v === 'string') strings.push(v); return v; });
    const stray = strings.filter((v) => !FIXED.has(v) && !/^(made-up[ -]|C:\\made-up\\)/.test(v));
    assert(strings.length > 50 && stray.length === 0, `the recording holds only made-up paths, ids and words, and fixed words${stray.length ? `; stray: ${[...new Set(stray)].join(' | ')}` : ''}`);
    const cleaned = JSON.stringify(clean({
      hook_event_name: 'Notification', notification_type: 'permission_prompt', prompt: 'REAL1', cwd: '/REAL2', transcript_path: '/REAL3', session_id: 'REAL4',
      a_new_field: 'REAL5', tool_name: 'mcp__REAL6__x', error: 'REAL7 went wrong', tool_input: { command: 'REAL8', list: ['REAL9'] }, tool_response: { stdout: 'REAL10', interrupted: false },
    }));
    assert(!cleaned.includes('REAL') && cleaned.includes('"Notification"') && cleaned.includes('"permission_prompt"') && cleaned.includes('"interrupted":false'),
      'the recorder replaces every path, id and word, an unknown field and a sentence under a kept name included');

    const real = installReporter('real');
    for (const [name, steps] of Object.entries(EXPECTED)) {
      const messages = recorded.sessions[name];
      assert(messages.map((m) => m.hook_event_name).join() === steps.map((s) => s[0]).join(), `"${name}" was recorded in the order this test expects`);
      const r = await play(real, messages);
      steps.forEach(([event, want, what], i) => assert(r.badges[i] === want, `${name}: ${what} (${event}): the badge says "${want}"${r.badges[i] === want ? '' : `, not "${r.badges[i]}"`}`));
      assert(r.other.every((b) => b === 'unknown'), `${name}: the other open pane's badge never changes`);
      assert(quiet(r) === '', `${name}: every hook ends well and prints nothing into the session${quiet(r)}`);
      assert(r.wire.length === messages.length && r.wire.every((l, i) => {
        const sent = JSON.parse(l);
        return Object.keys(sent).sort().join() === 'e,t,v' && sent.e === messages[i].hook_event_name;
      }), `${name}: only the message's name and the pane's own key crossed the pipe`);
    }

    // ---- planted breaks ----
    const renamed = await play(real, recorded.sessions.failed.map(({ hook_event_name: event, ...rest }) => ({ ...rest, event })));
    assert(wrongAt('failed', renamed.badges) === '0,1,2,3' && quiet(renamed) === '' && renamed.wire.length === 0, 'planted: Claude Code renames the field that names the message, and every step is caught');

    const deaf = installReporter('deaf', (file, src) => (file === 'pane-status-protocol.js' ? src.replace("  'StopFailure',\n", '').replace("  'StopFailure',\r\n", '') : src));
    const noFailure = await play(deaf, recorded.sessions.failed);
    assert(wrongAt('failed', noFailure.badges) === '2', 'planted: the reporter drops StopFailure, and exactly the failed turn is caught');

    const mute = installReporter('mute', (file, src) => (file === 'pane-status-reporter.js' ? src.replace('socket.end(line,', "socket.end('',") : src));
    const nothing = await play(mute, recorded.sessions.failed);
    assert(wrongAt('failed', nothing.badges) === '0,1,2,3' && quiet(nothing) === '' && nothing.connections === 4 && nothing.wire.length === 0, 'planted: the reporter connects but sends nothing, and every step is caught');
  } finally {
    process.chdir(__dirname);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { process.stderr.write(`  could not remove ${root}: ${e.code}\n`); }
  }
  process.stdout.write(`\nrecorded-hooks: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`UNCAUGHT: ${e && e.stack}\n`); process.exit(1); });
