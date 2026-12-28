'use strict';
// Run: node scripts/record-claude-prompt.js   (in a Claude Code cloud session; about 30 seconds)
//
// S74 (checklist step 86): records how a REAL Claude Code draws a permission prompt for a long,
// several-line command, for app/e2e/brain-card-answer.js and app/renderer/recorded-prompt.test.js,
// and writes app/e2e/fixtures/claude-permission-prompt.json. Run it again after a Claude Code update
// that changes the prompt. It is a tool for a builder: Mako and CI never run it.
//
// It starts the `claude` on PATH in the app's own terminal library, in a temporary folder with its
// own settings folder, and asks for one harmless made-up command. The prompt is never approved: the
// recording is made while it waits, then Claude Code is stopped. The login comes from the environment.
//
// When a terminal changes size Claude Code draws its whole screen again, so each recording is what it
// sends after a resize: one full screen with the prompt on it, twice: in a terminal the prompt fits
// in ("whole"), and in a lower one where its top is cut off ("cut"). Everything before that (the
// welcome screen, with the account's plan and this session's folder) is thrown away, and a recording
// that still names the temporary folder or a plan is refused.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const OUT = path.join(__dirname, '..', 'app', 'e2e', 'fixtures', 'claude-permission-prompt.json');
// A new pane in Mako's window at its first size is 86 by 23, so "whole" has to fit well inside that.
const SIZES = { whole: { cols: 80, rows: 20 }, cut: { cols: 80, rows: 14 } };
const COMMAND = [
  "printf 'line one of the made-up note, long enough that the terminal has to wrap it onto a second row and then even onto a third row, so a card that cuts it is caught, END-OF-LONG-LINE' > made-up-one.txt",
  "printf 'two' > made-up-two.txt",
  'cat made-up-one.txt made-up-two.txt',
].join('\n');
const PROMPT = `Use the Bash tool once, before saying anything. The command is these three lines, exactly as written, and nothing else: ${COMMAND.split('\n').join(' [NEWLINE] ')}   Each [NEWLINE] is a real line break.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const pty = require(path.join(__dirname, '..', 'app', 'node_modules', '@lydell', 'node-pty'));
  const version = execFileSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-record-'));
  const [config, work] = ['config', 'work'].map((d) => { const p = path.join(root, d); fs.mkdirSync(p); return p; });
  const log = path.join(root, 'hooks.jsonl');
  const hook = path.join(root, 'hook.js');
  fs.writeFileSync(hook, `const b = []; process.stdin.on('data', (c) => b.push(c)).on('end', () => require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(Buffer.concat(b).toString('utf8')) + '\\n'));`);
  const entry = { matcher: '', hooks: [{ type: 'command', command: `node "${hook}"`, timeout: 5 }] };
  const settings = path.join(root, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [entry], PreToolUse: [entry], Notification: [entry] } }));
  // The first-run questions, answered: they would otherwise take the prompt.
  fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, theme: 'dark', projects: { [work]: { hasTrustDialogAccepted: true } },
  }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) delete env[k];
  const child = pty.spawn('claude', ['--setting-sources', '', '--settings', settings, '--strict-mcp-config', '--permission-mode', 'default'],
    { cols: 100, rows: 30, cwd: work, env, name: 'xterm-256color' });
  let drawn = '';
  let exited = false;
  child.onData((d) => { drawn += d; });
  child.onExit(() => { exited = true; });
  const messages = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(JSON.parse(l))) : []);
  const wait = async (event, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end && !exited) {
      if (messages().some((m) => m.hook_event_name === event)) return;
      await sleep(100);
    }
    throw new Error(`${event} never came; got: ${messages().map((m) => m.hook_event_name).join(', ') || 'nothing'}${exited ? '; claude had ended' : ''}`);
  };
  try {
    await wait('SessionStart', 20000);
    await sleep(2500); // the input box is drawn after the hook runs
    child.write(PROMPT);
    await sleep(500);
    child.write('\r');
    await wait('Notification', 60000);
    const asked = messages().find((m) => m.hook_event_name === 'PreToolUse');
    if (!asked || asked.tool_input.command !== COMMAND) throw new Error('Claude Code asked for another command than the made-up one; run it again');
    const screens = {};
    for (const [name, size] of Object.entries(SIZES)) {
      await sleep(1000);
      drawn = '';
      child.resize(size.cols, size.rows);
      await sleep(1500);
      const from = drawn.indexOf('\x1b[2J');
      if (from < 0) throw new Error(`"${name}": Claude Code did not draw the whole screen again after the resize`);
      const bytes = drawn.slice(from);
      // Claude Code may jump over a space instead of drawing it, so the words are compared without spaces.
      const words = bytes.replace(/\x1b\[[0-9;?]*[A-Za-z]|\s/g, '');
      if (!words.includes('Doyouwanttoproceed?')) throw new Error(`"${name}": the prompt is not on the screen: ${words.slice(0, 300)}`);
      if (/mako-record|scratchpad|subscription|weekly|limit|@/i.test(words)) throw new Error(`"${name}": the screen shows more than the prompt; nothing kept`);
      if (/↑\d+moreline/.test(words) !== (name === 'cut')) throw new Error(`"${name}" is ${name === 'cut' ? 'not ' : ''}cut off at ${size.cols} by ${size.rows}; change SIZES`);
      screens[name] = { ...size, bytes };
    }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify({ claudeCode: version, recordedOn: `${new Date().toISOString().slice(0, 10)}, ${process.platform}`, command: COMMAND, screens }, null, 2)}\n`);
    process.stdout.write(`recorded: ${Object.entries(screens).map(([n, s]) => `${n} ${s.cols}x${s.rows}, ${s.bytes.length} characters`).join('; ')}\n`);
  } finally {
    if (!exited) child.kill();
    await sleep(500);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) {
      process.stderr.write(`record-claude-prompt: could not remove ${root} (${e.code}); delete it by hand\n`);
    }
  }
}

if (require.main === module) {
  main().then(() => process.exit(0), (e) => { process.stderr.write(`record-claude-prompt: ${e.message}\nNothing was written.\n`); process.exit(1); });
}
