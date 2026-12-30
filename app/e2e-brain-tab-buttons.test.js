'use strict';
// Run: node app/e2e-brain-tab-buttons.test.js
// S18: the e2e script that clicks Peek, Open PR and the "Marked ready on GitHub" rows
// (app/e2e/brain-tab-buttons.js) is well formed, brain-tab.js runs it in CI's step, its made-up GitHub
// answers are ones the app's own readers accept, isolated-profile.js answers only those addresses, and
// the stub claude's turn-end mode runs the Stop hook. The scenario itself starts Electron, so it runs
// in CI's e2e job.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const B = require('./e2e/brain-tab-buttons.js');
const { readyList } = require('./brain-ready.js');
const { createPublicPrReader } = require('./agent-prs-fallback.js');
const stage = require('./renderer/brain-stage.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

(async () => {
  process.stdout.write('\nthe scenario\n');
  const src = read('e2e', 'brain-tab-buttons.js');
  assert(B.SCENARIO.id === 'brain-tab-buttons' && typeof B.SCENARIO.run === 'function', 'the scenario is defined');
  assert(/for \(const s of \[SCENARIO, buttons\.SCENARIO, zoom\.SCENARIO, actions\.SCENARIO\]\) results\.push\(await runScenario\(s, opts\)\);/.test(read('e2e', 'brain-tab.js')), 'brain-tab.js, which CI runs, runs it too');
  const replaced = src.indexOf('shell.openExternal = record;');
  assert(replaced > 0 && replaced < src.indexOf('.click('), 'links are recorded from before the first click');
  for (const click of ['data-action="peek"]`);', 'page.click(OPEN_PR);', "page.click('#makoReadyMore');"]) assert(src.includes(click), `it makes a real click: ${click}`);
  assert(B.READY_SHOWN === stage.MERGES_SHOWN && B.READY.length > B.READY_SHOWN, 'there are more ready PRs than the list first shows');

  process.stdout.write('\nthe made-up GitHub answers\n');
  const sha = 'a'.repeat(40);
  const answers = B.githubAnswers(sha);
  const keys = Object.keys(answers);
  const list = readyList(answers[keys.find((k) => k.includes('base=main'))]);
  assert(JSON.stringify(list.items.map((i) => i.number)) === JSON.stringify(B.READY), 'the app\'s own rule finds exactly the seven ready PRs in them');
  const asked = [];
  const reader = createPublicPrReader({ fetch: async (u) => { asked.push(u); return new Response(JSON.stringify(answers[u.replace('https://api.github.com', '')] || {}), { status: 200 }); } });
  const got = await reader.read('mako-e2e', 'alpha');
  assert(got.ok && got.list.length === 1 && got.list[0].number === B.PR_NUMBER && got.list[0].headRefName === 'agent/has-pr' && got.list[0].isCrossRepository === false, 'the agent list\'s reader finds the one PR, on its own branch');
  assert(asked.length === 2 && asked.every((u) => keys.includes(u.replace('https://api.github.com', ''))), 'both addresses it reads are answered');

  process.stdout.write('\nisolated-profile.js answers only those\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  try {
    const probe = (doc) => {
      const file = path.join(tmp, 'answers.json');
      fs.writeFileSync(file, doc);
      const js = `
        const Module = require('module'); const load = Module._load;
        Module._load = (r, ...a) => (r === 'electron' ? { app: { setPath() {}, commandLine: { appendSwitch() {} } } } : load(r, ...a));
        globalThis.fetch = async () => new Response('"the real network"');
        require(${JSON.stringify(path.join(__dirname, 'e2e', 'isolated-profile.js'))});
        (async () => { for (const u of ['/repos/o/n/pulls?state=open', '/repos/o/n/pulls?state=open&page=2', '/user']) {
          console.log(await fetch('https://api.github.com' + u).then((r) => r.text(), (e) => e.message)); } })();`;
      return spawnSync(process.execPath, ['-e', js], { encoding: 'utf8', timeout: 10000, env: Object.assign({}, process.env, { MAKO_E2E_APPDATA: tmp, MAKO_E2E_HOME: tmp, MAKO_E2E_GITHUB_PULLS: '', MAKO_E2E_GITHUB_ANSWERS: file }) });
    };
    const ok = probe(JSON.stringify({ '/repos/o/n/pulls?state=open': [1] }));
    assert(ok.stdout.trim() === ['[1]', 'mako-e2e: no network to api.github.com', 'mako-e2e: no network to api.github.com'].join('\n'), `the named address is answered, any other is refused (${ok.stdout.trim()} ${ok.stderr.slice(0, 200)})`);
    assert(/MAKO_E2E_GITHUB_ANSWERS could not be read/.test(probe('not json').stderr), 'a file that isn\'t JSON stops the launch, by name');
    assert(/not a GitHub answer/.test(probe(JSON.stringify({ '/repos/o/n': {} })).stderr), 'an answer that isn\'t a list stops the launch, by name');

    process.stdout.write('\nthe stub claude: turn-end mode\n');
    const home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const seen = path.join(tmp, 'stop.txt');
    const hookJs = path.join(tmp, 'hook.js');
    fs.writeFileSync(hookJs, `require('fs').appendFileSync(${JSON.stringify(seen)}, require('fs').readFileSync(0, 'utf8') + '\\n');\n`);
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: process.execPath, args: [hookJs] }] }] } }));
    const run = async (log, profile, endTurn) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'e2e', 'stubs', 'claude-stub.js')], { stdio: 'ignore', env: Object.assign({}, process.env, { MAKO_E2E_CLAUDE_LOG: log, HOME: profile, USERPROFILE: profile }) });
      const until = async (fn, ms) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); };
      await until(() => lines(log).length > 0, 8000);
      await new Promise((r) => setTimeout(r, 600));
      const early = lines(`${log}.events.jsonl`).length;
      if (endTurn) { fs.writeFileSync(`${log}.end-turn`, ''); await until(() => lines(`${log}.events.jsonl`).length > 0, 8000); await new Promise((r) => setTimeout(r, 600)); }
      child.kill();
      return early;
    };
    const log = path.join(tmp, 'claude.log');
    fs.writeFileSync(`${log}.turns.json`, '{}');
    assert(await run(log, home, true) === 0, 'it runs no hook before the scenario ends the turn');
    assert(lines(seen).length === 1 && lines(seen)[0].hook_event_name === 'Stop', 'then the Stop hook once, with the event on its stdin');
    assert(lines(`${log}.events.jsonl`).some((e) => e.step === 'stop-hook' && e.ok === true), 'and records that it ran');
    const bare = path.join(tmp, 'bare.log');
    fs.writeFileSync(`${bare}.turns.json`, '{}');
    fs.mkdirSync(path.join(tmp, 'bare-home'));
    await run(bare, path.join(tmp, 'bare-home'), true);
    assert(lines(`${bare}.events.jsonl`).some((e) => e.step === 'stop-hook' && e.ok === false && /settings unreadable/.test(e.reason)), 'a profile with no hook is reported, not skipped');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  process.stdout.write(`\ne2e-brain-tab-buttons: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`e2e-brain-tab-buttons crashed: ${(e && e.stack) || e}\n`); process.exit(1); });
