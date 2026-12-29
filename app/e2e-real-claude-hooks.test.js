'use strict';
// Run: node app/e2e-real-claude-hooks.test.js
//
// S74: the parts of app/e2e/real-claude-hooks.js that need no window and no Claude Code: the stand-in
// service (which answer each request gets, who it refuses, where it listens), the environment the
// pane gets (no real login or address may reach it), the planted break's verdict, and the pin.

const fs = require('fs');
const http = require('http');
const path = require('path');
const e2e = require('./e2e/real-claude-hooks.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function ask(url, { method = 'POST', login, body = '{}' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: login ? { authorization: `Bearer ${login}` } : {} }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : body);
  });
}

const user = (content) => ({ role: 'user', content });
const tools = [{ name: 'Read' }, { name: 'Bash' }];

async function main() {
  process.stdout.write('\nwhich answer a request gets\n');
  const first = e2e.answerFor({ tools, messages: [user(e2e.FIRST_PROMPT)] });
  assert(first.kind === 'tool' && first.name === 'Bash' && first.turn, 'the first prompt gets a shell command');
  assert(e2e.answerFor({ tools: [{ name: 'PowerShell' }], messages: [user(e2e.FIRST_PROMPT)] }).name === 'PowerShell', 'in PowerShell when that is the only shell offered');
  const after = [user(e2e.FIRST_PROMPT), { role: 'assistant', content: [] }, user([{ type: 'tool_result', tool_use_id: 'x', content: '' }])];
  assert(e2e.answerFor({ tools, messages: after }).text === 'Done, made up.', 'the command\'s result gets the end of the turn');
  assert(e2e.answerFor({ tools, messages: [...after, user([{ type: 'text', text: e2e.SECOND_PROMPT }])] }).kind === 'error', 'the second prompt gets an error, with the first turn still in the history');
  assert(e2e.answerFor({ messages: [user(e2e.FIRST_PROMPT)] }).turn === false, 'a request with no tools (the session\'s title) is not part of the turn');
  const noShell = e2e.answerFor({ tools: [{ name: 'Read' }], messages: [user(e2e.FIRST_PROMPT)] });
  assert(noShell.kind === 'text' && /No shell tool/.test(noShell.text), 'no shell tool offered: it says so, and the e2e check then fails at the question');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/v1/messages?beta=true`;
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), `it listens on this machine only (${s.url})`);
    assert((await ask(url, { body: '{}' })).status === 401, 'a request without this run\'s login is refused');
    assert((await ask(url, { login: 'another' })).status === 401, 'and so is one with another login');
    assert(s.seen.length === 2 && s.seen.every((x) => /^refused/.test(x)), 'both refusals are on its record, which the e2e check compares');
    assert((await ask(`${s.url}/v1/other`, { login: s.login })).status === 404, 'any other address is not found');
    assert((await ask(url, { login: s.login, method: 'GET' })).status === 404, 'and so is any other method');
    assert((await ask(url, { login: s.login, body: 'not json' })).status === 400, 'a body that is not JSON is refused');
    assert(s.other.join() === 'POST /v1/other,GET /v1/messages', 'and both are kept, to be printed at the end of a run');
    let answered = false;
    const turn = ask(url, { login: s.login, body: JSON.stringify({ model: 'm', tools, messages: [user(e2e.FIRST_PROMPT)] }) }).then((x) => { answered = true; return x; });
    const title = await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', messages: [user(e2e.FIRST_PROMPT)] }) });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert(title.status === 200 && !answered, 'a turn waits until it is let go, and a title doesn\'t');
    s.release();
    const ok = await turn;
    const events = ok.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(ok.status === 200 && events[0].type === 'message_start' && events[events.length - 1].type === 'message_stop', 'a turn is answered as a stream, from message_start to message_stop');
    assert(events.some((e) => e.delta && e.delta.stop_reason === 'tool_use') && JSON.parse(events[2].delta.partial_json).command === first.command, 'which carries the whole command');
    const bad = await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', tools, messages: [user(e2e.SECOND_PROMPT)] }) });
    assert(bad.status === 400 && JSON.parse(bad.text).type === 'error', 'the second prompt\'s error has the service\'s error shape');
  } finally { await s.stop(); }
  assert(await ask(`${s.url}/v1/messages`, { login: s.login }).then(() => false, () => true), 'once stopped, nothing listens there');

  process.stdout.write('\nthe pane\'s environment\n');
  const base = {
    Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', anthropic_base_url: 'https://real', CLAUDE_CODE_OAUTH_TOKEN: 'real', CLAUDECODE: '1',
    HTTPS_PROXY: 'http://proxy', no_proxy: 'x', KEEP: 'kept',
  };
  const env = e2e.claudeEnv(base, { url: 'http://127.0.0.1:1', login: 'made-up-x' }, 'C:\\pinned');
  assert(!Object.values(env).some((v) => /real/.test(v)), 'no login or address this machine has is passed on, whatever its spelling');
  assert(env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:1' && env.ANTHROPIC_AUTH_TOKEN === 'made-up-x', 'only the stand-in\'s');
  assert(!Object.keys(env).some((k) => /proxy/i.test(k)), 'and no proxy, so a request to this machine stays on it');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH.startsWith(`C:\\pinned${path.delimiter}`) && env.PATH.endsWith('C:\\old'), 'the pinned Claude Code comes first on the one PATH');
  assert(env.KEEP === 'kept', 'everything else is left as it was');
  const answers = e2e.firstRunAnswers(['C:\\a\\b']);
  assert(answers.projects['C:\\a\\b'] && answers.projects['C:/a/b'], 'the folder is trusted in both spellings Claude Code may use');

  process.stdout.write('\nthe planted break\n');
  const checks = (bad) => ({ checks: [{ label: 'x', ok: true }, ...bad.map((label) => ({ label, ok: false }))] });
  assert(e2e.plantedVerdict(checks([e2e.PLANTED])) === null, 'is right when exactly the check it spoils fails');
  assert(/nothing/.test(e2e.plantedVerdict(checks([]))), 'is wrong when nothing fails: the check can\'t see the break');
  assert(/other/.test(e2e.plantedVerdict(checks([e2e.PLANTED, 'other']))), 'is wrong when something else fails too');
  assert(/did not finish/.test(e2e.plantedVerdict({ error: 'threw', checks: [] })), 'is wrong when the launch didn\'t finish');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-claude-hooks\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-hooks: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
