'use strict';
// Run: node app/e2e-terminal-paste.test.js
// S74: the terminal paste check (app/e2e/terminal-paste.js) is well formed, plants its breaks where
// Mako's page really reads them, and runs last in CI's e2e job; and its stub `claude` records what it
// is given, run for real here. The scenario itself starts Electron, so it runs in the e2e job.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { SCENARIOS, PLANTED } = require('./e2e/terminal-paste.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');
let passed = 0;
const failed = 0; // a failed check throws, and the run ends with exit code 1
const ok = (cond, label) => { assert.ok(cond, label); process.stdout.write(`  ✓ ${label}\n`); passed += 1; };

(async () => {
  ok(SCENARIOS.length === 1 + PLANTED.length && SCENARIOS[0].id === 'terminal-paste', 'Mako as it is runs first, then one launch per planted break');
  const src = read('e2e', 'terminal-paste.js');
  const ids = [...src.matchAll(/^ +check\('([a-z0-9-]+)'/gm)].map((m) => m[1])
    .concat([...src.matchAll(/^ +\['([a-z-]+)', '[^']+', \(\) =>/gm)].map((m) => m[1]), ['lines-ctrl-v', 'lines-right-click', 'shell-one']);
  ok(src.includes('checkPaste(`lines-${id}`') && src.includes("'shell-one'"), 'the three-line pastes and the shell\'s one line are checked');
  ok(ids.length === 14 && new Set(ids).size === ids.length, `every check has its own id (${ids.join(', ')})`);
  const caught = new Set(PLANTED.flatMap((p) => p.mustFail));
  ok([...caught].every((id) => ids.includes(id)), 'every break names checks that exist');
  // The two left have no break of their own: they must hold in both planted launches.
  ok(ids.filter((id) => !caught.has(id)).sort().join() === 'interrupt,osc52-read', 'every other check is tripped by at least one planted break');
  // app.js must read these from window at call time, or a planted break would change nothing.
  const appJs = read('renderer', 'app.js');
  for (const name of ['ccTermKeys.handlePasteKey(', 'ccClipboardConsumer.createClipboardConsumer(', 'ccClipboardConsumer.createOscClipboardRefusal(', 'ccClipboardConsumer.pastePolicyFor(']) {
    ok(appJs.includes(`window.${name}`), `app.js calls window.${name.slice(0, -1)}`);
  }

  const ci = read('..', '.github', 'workflows', 'ci.yml');
  const job = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
  const runs = [...job.matchAll(/^        run: (.+)$/gm)].map((m) => m[1]);
  ok(runs[runs.length - 1] === 'node e2e/terminal-paste.js --artifacts e2e-artifacts', 'CI\'s Windows e2e job runs it, as its last check');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  try {
    const log = path.join(tmp, 'claude.log');
    fs.writeFileSync(`${log}.osc52`, 'planted');
    const child = spawn(process.execPath, [path.join(__dirname, 'e2e', 'stubs', 'paste-stub.js'), '--x'],
      { env: Object.assign({}, process.env, { MAKO_E2E_CLAUDE_LOG: log }), stdio: ['pipe', 'pipe', 'inherit'] });
    // Listened for from the start, so a stub that dies at once can't leave this waiting for ever.
    const exited = new Promise((r) => { child.once('exit', r); child.once('error', r); });
    child.stdin.on('error', () => { /* a stub that died; the checks below fail */ });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stdin.write('\x1b[200~a\rb\x1b[201~');
    const end = Date.now() + 8000;
    const done = () => [log, `${log}.input.jsonl`, `${log}.osc52.sent`].every((f) => fs.existsSync(f));
    while (Date.now() < end && !done()) await new Promise((r) => setTimeout(r, 50));
    child.kill();
    await exited;
    ok(done(), 'the stub logs its start, its input and its clipboard request');
    ok(JSON.parse(fs.readFileSync(`${log}.input.jsonl`, 'utf8').split('\n')[0]).text === '\x1b[200~a\rb\x1b[201~', 'the stub records its input character for character');
    ok(JSON.parse(fs.readFileSync(log, 'utf8')).tty === false, 'and says when it has no terminal');
    ok(out.startsWith('\x1b[?2004h') && out.includes('\x1b]52;c;?\x07') && out.includes(`\x1b]52;c;${Buffer.from('planted').toString('base64')}\x07`), 'it turns bracketed paste on and sends real OSC 52 requests');
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  process.stdout.write(`\ne2e-terminal-paste: ${passed} passed, ${failed} failed\n`);
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e && e.stack}\n`); process.exit(1); });
