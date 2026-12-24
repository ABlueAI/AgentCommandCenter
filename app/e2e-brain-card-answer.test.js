'use strict';
// Run: node app/e2e-brain-card-answer.test.js
// S18: the e2e check that a question card's answer reaches the pane (app/e2e/brain-card-answer.js)
// is well formed and runs in CI, and the stub claude's two new behaviours work, run for real here:
// `--version` answers a version line without logging, and question mode draws the menu, runs the
// Notification hook from the profile's Claude settings with the event on its stdin, and reports a
// missing hook instead of hiding it. The scenario itself starts Electron, so it runs in CI's e2e job.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const B = require('./e2e/brain-card-answer.js');
const { parseVersion, isVersionSupported } = require('./pane-status/pane-status-version.js');
const { readPrompt } = require('./renderer/brain-stage.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const STUB = path.join(__dirname, 'e2e', 'stubs', 'claude-stub.js');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function runQuestionMode(home, log) {
  // A pipe, not a terminal, stands in for the pane here: the stub says so in its events, and the
  // drawing and the hook are what this checks (the key path runs in the e2e, in a real pane).
  const env = Object.assign({}, process.env, { MAKO_E2E_CLAUDE_LOG: log, HOME: home, USERPROFILE: home });
  const child = spawn(process.execPath, [STUB, '--session-id', 'abc'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const end = Date.now() + 8000;
  while (Date.now() < end && !lines(`${log}.events.jsonl`).some((e) => e.step === 'hook')) await new Promise((r) => setTimeout(r, 100));
  child.kill();
  return out;
}

(async () => {
  process.stdout.write('\nthe scenario\n');
  assert(B.SCENARIO.id === 'brain-card-answer' && typeof B.SCENARIO.run === 'function', 'the scenario is defined');
  const src = fs.readFileSync(path.join(__dirname, 'e2e', 'brain-card-answer.js'), 'utf8');
  assert(/launch\(\{ instance: 'stable' \}\)/.test(src), 'it starts the stable copy (the dev copy never sets pane status up)');
  assert(/page\.click\(`\$\{SETUP\} \.pane-status-setup-action`\)/.test(src), 'pane status is set up from its own button, as Blue does it');
  assert(/page\.click\('#agentGrid \[data-act="claude"\]'\)/.test(src), 'the Claude pane is opened from the Agents grid');
  assert(/evaluate\(\(sel\) => document\.querySelector\(sel\)\.click\(\), BUTTON\)/.test(src), 'a click the page makes itself is tried first');
  assert(/await m\.page\.click\(BUTTON\);/.test(src), 'then a real mouse click on the answer');
  for (const label of ['2: the card shows the pane\'s question', '2: the pane\'s node reads "needs you"',
    '3: and no key reached the pane', '4: Blue\'s click on "Blue" sent exactly the key "2" to the pane']) {
    assert(src.includes(`'${label.replace(/'/g, "\\'")}'`), `it checks "${label}"`);
  }
  assert(src.includes("'brain-card-answer.png'"), 'it takes the picture brain-card-answer.png');
  // The menu the stub draws is one the brain tab's own prompt reader turns into a question card with
  // every choice as an answer (none approves or widens), so the e2e can't pass on a menu it ignores.
  const drawn = ['', B.QUESTION, '', ...B.OPTIONS.map((o, i) => `${i === 0 ? '❯' : ' '} ${i + 1}. ${o}`)];
  const prompt = readPrompt(drawn);
  assert(prompt && prompt.kind === 'question' && prompt.question === B.QUESTION, 'the brain tab reads the stub\'s menu as a question');
  assert(prompt && JSON.stringify(prompt.options.map((o) => o.label)) === JSON.stringify(B.OPTIONS), 'with every choice, in order');

  process.stdout.write('\nthe stub claude: --version\n');
  {
    const env = Object.assign({}, process.env); delete env.MAKO_E2E_CLAUDE_LOG;
    const r = spawnSync(process.execPath, [STUB, '--version'], { env, encoding: 'utf8', timeout: 10000 });
    assert(r.status === 0, 'it exits 0, even with no log set (the probe runs outside any pane)');
    const v = parseVersion(r.stdout.trim());
    assert(v === '2.1.330' && isVersionSupported(v), 'its line parses as a version pane status supports');
  }

  process.stdout.write('\nthe stub claude: question mode\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  try {
    // A Notification hook in pane status's exec form ({ command, args }) that records its stdin.
    const home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const seen = path.join(tmp, 'hook-stdin.txt');
    const hookJs = path.join(tmp, 'hook.js');
    fs.writeFileSync(hookJs, `require('fs').writeFileSync(${JSON.stringify(seen)}, require('fs').readFileSync(0, 'utf8'));\n`);
    const q = (p) => (process.platform === 'win32' ? `"${p}"` : p);
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
      hooks: { Notification: [{ matcher: '', hooks: [{ type: 'command', command: process.execPath, args: [q(hookJs)], timeout: 10 }] }] },
    }));
    const log = path.join(tmp, 'claude.log');
    fs.writeFileSync(`${log}.menu.json`, JSON.stringify({ question: B.QUESTION, options: B.OPTIONS }));
    const out = await runQuestionMode(home, log);
    assert(out.includes(B.QUESTION) && out.includes(`❯ 1. ${B.OPTIONS[0]}`) && out.includes(`  2. ${B.OPTIONS[1]}`), 'it draws the question over a numbered menu with the cursor on 1');
    let payload = null;
    try { payload = JSON.parse(fs.readFileSync(seen, 'utf8')); } catch { /* reported below */ }
    assert(payload && payload.hook_event_name === 'Notification', 'it runs the Notification hook with the event on its stdin');
    const ev = lines(`${log}.events.jsonl`);
    assert(ev.some((e) => e.step === 'hook' && e.ok === true && e.code === 0), 'and records that the hook ran and exited 0');
    assert(ev.some((e) => e.step === 'keys' && e.ok === false), 'with no terminal on stdin it says so instead of waiting silently');
    assert(lines(log).length === 1 && lines(log)[0].argv.join(' ') === '--session-id abc', 'it still logs its arguments once');

    // No hook installed: the stub reports it, so the e2e can say why no card came.
    const bare = path.join(tmp, 'bare-home');
    fs.mkdirSync(bare);
    const log2 = path.join(tmp, 'claude2.log');
    fs.writeFileSync(`${log2}.menu.json`, JSON.stringify({ question: B.QUESTION, options: B.OPTIONS }));
    await runQuestionMode(bare, log2);
    assert(lines(`${log2}.events.jsonl`).some((e) => e.step === 'hook' && e.ok === false && /settings unreadable/.test(e.reason)), 'a profile with no Claude settings is reported, not skipped');

    // Without a menu file the stub behaves as before: no question, no hook, no events.
    const log3 = path.join(tmp, 'claude3.log');
    const r3 = spawnSync(process.execPath, [STUB, '--x'], { env: Object.assign({}, process.env, { MAKO_E2E_CLAUDE_LOG: log3, HOME: home, USERPROFILE: home }), encoding: 'utf8', timeout: 2000 });
    assert(!String(r3.stdout).includes(B.QUESTION) && !fs.existsSync(`${log3}.events.jsonl`), 'with no menu file it draws nothing and runs no hook');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  process.stdout.write('\nCI\n');
  const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
  assert(/run: node e2e\/brain-card-answer\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');
  assert(e2e.indexOf('e2e/brain-card-answer.js') > e2e.indexOf('e2e/first-window-smoke.js --artifacts'), 'after the first-window smoke');

  process.stdout.write(`\ne2e-brain-card-answer: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`e2e-brain-card-answer crashed: ${e && e.stack}\n`); process.exit(1); });
