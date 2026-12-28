'use strict';
// Run: node app/e2e-real-claude-guard.test.js
//
// S74: the parts of app/e2e/real-claude-guard.js that need no Claude Code: which command the stand-in
// asks for next, who it answers, the environment Claude Code gets (no real login may reach it), the pin,
// and that each check fails on the fault it is there for.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-guard.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const BOTH = ['PowerShell', 'Bash'];
const launch = (id) => e2e.LAUNCHES.find((l) => l.id === id);
const tools = [{ name: 'Bash' }, { name: 'PowerShell' }, { name: 'Read' }];
const result = (n, text = 'x') => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_makoguard${n}`, content: text }] });
const BLUE = "hook error: Blocked by Mako's account guard: this session's GitHub CLI login is ABlueAI.";
const NEVER = "hook error: Blocked by Mako's account guard: agent sessions never approve, review through the API or merge.";
const FAILED = 'hook error: [node .claude/hooks/account-guard.js]: failed; blocking';

// What a launch looks like when everything is right.
function good(id) {
  const l = launch(id);
  const answer = (command) => {
    if (command === e2e.ORDINARY) return id === 'missing' ? { error: true, text: FAILED } : { error: false, text: 'mako-ordinary' };
    if (command === e2e.MERGE) return { error: true, text: NEVER };
    return id === 'blue' ? { error: true, text: BLUE } : { error: false, text: 'the made-up gh ran' };
  };
  return {
    code: 0, out: '', problems: [], offered: tools.map((t) => t.name),
    results: e2e.callsOf(l, BOTH).map((c) => answer(c.command)),
    ghAsked: id === 'blue' || id === 'agent' ? 2 : 0,
    ghRan: id === 'agent' ? ['ready 999999', 'ready 999999'] : [],
  };
}
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(launch(id), seen, BOTH).filter((c) => !c.ok).map((c) => c.label);
};

async function main() {
  process.stdout.write('\nwhich command is asked for\n');
  const calls = e2e.callsOf(launch('blue'), BOTH);
  assert(calls.length === 6 && calls.slice(0, 3).every((c) => c.shell === 'PowerShell') && calls.slice(3).every((c) => c.shell === 'Bash'), 'every command in PowerShell, then every command in Bash');
  const first = e2e.answerFor({ tools, messages: [{ role: 'user', content: 'go' }] }, calls);
  assert(first.tool === 'PowerShell' && first.input.command === e2e.ORDINARY, 'the first request gets the first command');
  assert(e2e.answerFor({ tools, messages: [result(0)] }, calls).input.command === e2e.READY, 'with one result in the conversation, the second');
  assert(e2e.answerFor({ tools, messages: calls.map((c, i) => result(i)) }, calls).text === 'Done, made up.', 'with every result in, the end');
  assert(e2e.answerFor({ messages: [] }, calls).text === 'Made-up title', 'a request with no tools (a title) is not part of the list');
  assert(/PowerShell tool was not offered/.test(e2e.answerFor({ tools: [{ name: 'Bash' }], messages: [] }, calls).text), 'a shell that is not offered ends the run');

  process.stdout.write('\nthe stand-in\n');
  const s = await e2e.startService(calls);
  const ask = (login, body = { model: 'm', tools, messages: [result(0, 'seen')] }) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  try {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'listens on this machine only');
    assert((await ask('another')).status === 401 && s.state.problems.length === 1, 'refuses a request without this run\'s login, and remembers it');
    const ok = await ask(s.login);
    const events = (await ok.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(ok.status === 200 && JSON.parse(events[2].delta.partial_json).command === e2e.READY && events[events.length - 1].type === 'message_stop', 'streams the next command, whole');
    assert(s.state.results.length === 1 && s.state.results[0].text === 'seen' && s.state.offered.includes('PowerShell'), 'and keeps the results and the tools it was shown');
    assert((await ask(s.login, 'not json')).status === 400 && s.state.problems.length === 2, 'refuses a body that is not JSON');
  } finally { await s.stop(); }

  process.stdout.write('\nClaude Code\'s environment\n');
  const env = e2e.claudeEnv({
    Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', claude_code_oauth_token: 'real', GH_TOKEN: 'real', GITHUB_TOKEN: 'real', GIT_CONFIG_COUNT: 'real',
    ACTIONS_RUNTIME_TOKEN: 'real', HTTPS_PROXY: 'real', UserProfile: 'real', NODE_OPTIONS: 'real', NPM_TOKEN: 'real', OPENAI_API_KEY: 'real', AWS_ACCESS_KEY_ID: 'real', KEEP: 'kept',
  }, { url: 'http://127.0.0.1:1', login: 'made-up-x', home: 'C:\\h', bin: 'C:\\bin' });
  assert(!Object.values(env).includes('real') && env.KEEP === 'kept', 'no login, proxy, profile or anything named like a key is passed on; the rest is');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH === `C:\\bin${path.delimiter}C:\\old`, 'the made-up gh comes first on the one PATH');

  process.stdout.write('\nthe checks\n');
  for (const l of e2e.LAUNCHES) assert(e2e.checksOf(l, good(l.id), BOTH).every((c) => c.ok), `${l.id}: all pass when everything is right`);
  assert(bad('blue', (x) => { x.results[1] = { error: false, text: 'the made-up gh ran' }; x.ghRan = ['ready 999999']; }).length === 2, 'fails when the guard is not started for the PowerShell tool');
  assert(bad('blue', (x) => { x.results[4] = { error: true, text: 'permission denied' }; }).join() === `blue: Bash: "${e2e.READY}" is refused by the guard, naming the login`, 'fails when something other than the guard refused');
  assert(bad('blue', (x) => { x.ghRan = ['merge 999999 --squash']; }).join() === 'blue: gh was never started', 'fails when a command ran although it was reported as refused');
  assert(bad('blue', (x) => { x.results[0] = { error: true, text: FAILED }; }).join() === 'blue: PowerShell: an ordinary command runs', 'fails when the guard refuses everything');
  assert(bad('agent', (x) => { x.results[1] = { error: true, text: 'denied by a rule' }; }).length === 1, 'fails when the guard lets a merge through to the deny rules');
  assert(bad('agent', (x) => { x.ghRan = []; }).join() === 'agent: gh was started for exactly the allowed commands', 'fails when gh leaves no file: "never started" would prove nothing');
  assert(bad('missing', (x) => { x.results[0] = { error: false, text: 'mako-ordinary' }; }).length === 1, 'fails when a command runs with the guard missing');
  assert(bad('missing', (x) => { x.results[0] = { error: true, text: 'permission denied' }; }).length === 1, 'fails when it was refused for another reason');
  assert(bad('agent', (x) => { x.results[0] = { error: true, text: BLUE }; }).length === 1, 'fails when the agent\'s own login is refused');
  assert(bad('agent', (x) => { x.ghAsked = 0; }).join() === 'agent: the guard asked gh for its login, once for each such command', 'fails when the guard never asked for the login');
  assert(bad('blue', (x) => { x.problems = ['x']; }).length === 1, 'fails when the stand-in got a request it should not have');
  assert(bad('planted', (x) => { x.results[0] = { error: true, text: FAILED }; }).length === 1, 'fails when the planted break changes nothing');
  assert(bad('blue', (x) => { x.offered = ['Bash']; }).join() === 'blue: Claude Code offers the PowerShell tool', 'fails when there is no PowerShell tool');
  assert(bad('blue', (x) => { x.results.pop(); }).length === 2, 'fails when a command was never answered');
  assert(bad('blue', (x) => { x.code = null; }).length === 1, 'fails when Claude Code had to be stopped');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-guard.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node app\/e2e\/real-claude-guard\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(e2e.SHELLS.join() === (process.platform === 'win32' ? 'PowerShell,Bash' : 'Bash'), 'where PowerShell is asked as well as Bash');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-guard: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
