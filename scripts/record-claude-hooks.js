'use strict';
// Run: node scripts/record-claude-hooks.js   (in a Claude Code cloud session; about 90 seconds)
//
// S74: records the messages a REAL Claude Code sends to its hooks, for app/pane-status/recorded-hooks.test.js, and
// writes them to app/pane-status/fixtures/claude-hooks-recorded.json. Run it again after a Claude Code update that
// changes hooks, then run the test. It is a tool for a builder: Mako and CI never run it.
//
// It starts the `claude` on PATH twice, each in the app's own terminal library and in its own temporary
// folder and settings folder, so nobody's settings or sessions are read or changed:
//   1. "worked": a prompt, a read-only command, a command that asks for permission (answered Yes),
//      the end of the turn, the reminder about a minute later, then /exit. This one uses the model.
//   2. "failed": a prompt whose request goes to a port on this machine where nothing listens, then /exit.
// The login comes from the environment, as in a cloud session; on a PC the temporary settings folder
// has none, so the recording stops and says which message never came.
//
// Nothing personal is kept: clean() replaces every path, id and word, and any field it doesn't know.
// What stays is the shape, numbers, true/false, and one-word values of the fields listed in KEEP.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const OUT = path.join(__dirname, '..', 'app', 'pane-status', 'fixtures', 'claude-hooks-recorded.json');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'];
const KEEP = new Set(['hook_event_name', 'source', 'permission_mode', 'tool_name', 'notification_type', 'reason', 'error', 'level']);
const FIXED_WORD = /^[A-Za-z_]{1,40}$/; // a sentence, a path or an MCP tool's name under one of those is replaced too

function clean(value, key) {
  if (Array.isArray(value)) return value.map((v) => clean(v, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, k)]));
  if (typeof value !== 'string' || value === '' || (KEEP.has(key) && FIXED_WORD.test(value))) return value;
  if (/_id$/.test(key)) return `made-up-${key.replace(/_/g, '-')}`;
  if (/(_path|^cwd)$/.test(key)) return `C:\\made-up\\${key}`;
  return 'made-up words';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(name, extraEnv, drive) {
  const pty = require(path.join(__dirname, '..', 'app', 'node_modules', '@lydell', 'node-pty'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-record-'));
  const [config, work] = ['config', 'work'].map((d) => { const p = path.join(root, d); fs.mkdirSync(p); return p; });
  const log = path.join(root, 'hooks.jsonl');
  const hook = path.join(root, 'hook.js');
  fs.writeFileSync(hook, `const b = []; process.stdin.on('data', (c) => b.push(c)).on('end', () => require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(Buffer.concat(b).toString('utf8')) + '\\n'));`);
  const settings = path.join(root, 'settings.json');
  const entry = { matcher: '', hooks: [{ type: 'command', command: `node "${hook}"`, timeout: 5 }] };
  fs.writeFileSync(settings, JSON.stringify({ hooks: Object.fromEntries(EVENTS.map((e) => [e, [entry]])) }));
  // The first-run questions, answered: they would otherwise take the prompt.
  fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, theme: 'dark', projects: { [work]: { hasTrustDialogAccepted: true } },
  }));
  const env = { ...process.env, ...extraEnv, CLAUDE_CONFIG_DIR: config };
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) delete env[k];
  const child = pty.spawn('claude', ['--setting-sources', '', '--settings', settings, '--strict-mcp-config', '--permission-mode', 'default'],
    { cols: 100, rows: 30, cwd: work, env, name: 'xterm-256color' });
  let exited = null;
  let tail = ''; // the last of what Claude Code drew, for an error message in this terminal only
  child.onData((d) => { tail = (tail + d).slice(-4000); });
  child.onExit((e) => { exited = e; });
  const messages = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(JSON.parse(l))) : []);
  const wait = async (event, count, ms) => {
    const end = Date.now() + ms;
    for (let last = false; !last;) {
      last = exited !== null || Date.now() >= end; // read once more after either, then stop
      if (last) await sleep(300);
      if (messages().filter((m) => m.hook_event_name === event).length >= count) return;
      if (!last) await sleep(100);
    }
    const drawn = tail.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b./g, ' ').replace(/[^\P{C}\n]/gu, ' ').replace(/\s+/g, ' ').slice(-800);
    throw new Error(`"${name}": ${event} number ${count} never came; got: ${messages().map((m) => m.hook_event_name).join(', ') || 'nothing'}; `
      + `${exited ? `claude had ended with code ${exited.exitCode}` : 'claude was still running'}. Its screen (may name your account: don't post it): ${drawn}`);
  };
  const type = async (text) => { child.write(text); await sleep(500); child.write('\r'); };
  try {
    await wait('SessionStart', 1, 20000);
    await sleep(2500); // the input box is drawn after the hook runs
    await drive({ child, wait, type });
    await type('/exit');
    await wait('SessionEnd', 1, 15000);
    return messages().map((m) => clean(m));
  } finally {
    if (!exited) child.kill();
    await sleep(500);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) {
      process.stderr.write(`record-claude-hooks: could not remove ${root} (${e.code}); it holds the uncleaned messages, so delete it by hand\n`);
    }
  }
}

async function main() {
  const version = execFileSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
  const results = await Promise.allSettled([ // both end and clean up, whatever happens to one
    session('worked', {}, async ({ child, wait, type }) => {
      await type("Use the Bash tool twice, one command per call, exactly as written, then say done. First: ls   Second: printf 'made up' > made-up.txt");
      await wait('Notification', 1, 60000); // the permission question
      await sleep(1000);
      child.write('1'); // Yes, once
      await wait('Stop', 1, 40000);
      await wait('Notification', 2, 90000); // the reminder that it is waiting for you
    }),
    // A made-up login and this machine's address, so nothing of this request leaves the machine.
    session('failed', {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'made-up', ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '', CLAUDE_CODE_MAX_RETRIES: '0', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
    }, async ({ wait, type }) => {
      await type('say hello');
      await wait('StopFailure', 1, 30000);
      await sleep(1000);
    }),
  ]);
  const errors = results.filter((x) => x.status === 'rejected').map((x) => x.reason.message);
  if (errors.length) throw new Error(errors.join('\n'));
  const [worked, failed] = results.map((x) => x.value);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify({ claudeCode: version, recordedOn: `${new Date().toISOString().slice(0, 10)}, ${process.platform}`, sessions: { worked, failed } }, null, 2)}\n`);
  for (const [name, list] of Object.entries({ worked, failed })) process.stdout.write(`${name}: ${list.map((m) => m.hook_event_name).join(' ')}\n`);
}

if (require.main === module) {
  main().then(() => process.exit(0), (e) => { process.stderr.write(`record-claude-hooks: ${e.message}\nNothing was written.\n`); process.exit(1); });
}

module.exports = { clean, KEEP };
