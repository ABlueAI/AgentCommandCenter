'use strict';
// Run: node app/e2e-real-claude-resume.test.js
//
// S74: the parts of app/e2e/real-claude-resume.js that need no window and no Claude Code: how a
// request is read (which prompt, and what is in front of it), the stand-in service (who it refuses,
// where it listens), the environment the pane gets (no real login or address may reach it), the
// planted break's verdict, and the pin.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const e2e = require('./e2e/real-claude-resume.js');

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
const assistant = (content) => ({ role: 'assistant', content });
const tools = [{ name: 'Read' }];
const [one, two] = e2e.TURNS;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  process.stdout.write('\nwhat a request holds\n');
  assert(same(e2e.readRequest({ tools, messages: [user(one.prompt)] }), { turn: 0, prompts: [], answers: [] }), 'a first prompt has nothing in front of it');
  assert(same(e2e.readRequest({ tools, messages: [user(one.prompt), assistant([{ type: 'text', text: one.answer }]), user([{ type: 'text', text: two.prompt }])] }),
    { turn: 1, prompts: [0], answers: [0] }), 'a resumed one has the old prompt and its answer in front');
  assert(same(e2e.readRequest({ tools, messages: [user(one.prompt), user(two.prompt)] }), { turn: 1, prompts: [0], answers: [] }), 'an answer that is missing is seen to be missing');
  assert(same(e2e.readRequest({ tools, messages: [user(two.prompt)] }), { turn: 1, prompts: [], answers: [] }), 'and so is a conversation that was not resumed');
  assert(e2e.readRequest({ messages: [user(one.prompt)] }).turn === -1, 'a request with no tools (the session\'s title) is not a turn');
  assert(e2e.readRequest({ tools, messages: [user('something else')] }).turn === -1 && e2e.readRequest({}).turn === -1 && e2e.readRequest(null).turn === -1, 'and neither is one with other words, or none');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/v1/messages?beta=true`;
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), `it listens on this machine only (${s.url})`);
    assert((await ask(url, { body: '{}' })).status === 401 && (await ask(url, { login: 'another' })).status === 401, 'a request without this run\'s login is refused');
    assert((await ask(url, { login: s.login, body: 'not json' })).status === 400, 'a body that is not JSON is refused');
    assert(s.problems.length === 3, 'each refusal is on its record, which fails the e2e check');
    assert((await ask(`${s.url}/v1/other`, { login: s.login })).status === 404 && (await ask(url, { login: s.login, method: 'GET' })).status === 404, 'any other address or method is not found');
    assert(s.other.join() === 'POST /v1/other,GET /v1/messages', 'and both are kept, to be printed at the end of a run');
    const ok = await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', tools, messages: [user(one.prompt)] }) });
    const events = ok.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[0].type === 'message_start' && events[events.length - 1].type === 'message_stop' && events[2].delta.text === one.answer, 'a prompt gets its own answer, as a whole stream');
    await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', messages: [user(one.prompt)] }) });
    assert(s.turns.length === 1 && s.turns[0].turn === 0 && s.problems.length === 3, 'only the prompt is counted, not the title');
    await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', tools, messages: [user('garbled')] }) });
    assert(s.turns.length === 1 && s.problems.length === 4 && /none of this run's.*garbled/.test(s.problems[3]), 'a prompt that is none of this run\'s is on the record, with its words');
    assert((await ask(`${s.url}/v1/messages/batches`, { login: s.login })).status === 404, 'and nothing else under /v1/messages is answered as one');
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
  assert(env.DISABLE_AUTOUPDATER === '1' && env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '1' && env.CLAUDE_CODE_MAX_RETRIES === '0', 'and it neither updates itself, nor calls anything else, nor tries again');
  assert(env.KEEP === 'kept', 'everything else is left as it was');

  process.stdout.write('\nthe conversation files\n');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-resume-test-'));
  try {
    assert(same(e2e.conversations(home), {}), 'none before Claude Code has run');
    const dir = path.join(home, '.claude', 'projects', 'a-folder');
    fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'abc.jsonl'), '');
    fs.writeFileSync(path.join(home, '.claude', 'projects', 'loose.txt'), '');
    assert(same(e2e.conversations(home), { abc: path.join(dir, 'abc.jsonl') }), 'found by session ID, and nothing else is taken for one');
    const line = (o) => `${JSON.stringify(o)}\n`;
    fs.writeFileSync(path.join(dir, 'abc.jsonl'), line({ type: 'user', version: '1.2.3', message: user(one.answer) }));
    assert(!e2e.readConversation(path.join(dir, 'abc.jsonl')).has(one.answer), 'an answer counts as saved only from the assistant');
    fs.appendFileSync(path.join(dir, 'abc.jsonl'), `${line({ type: 'assistant', version: '1.2.3', message: assistant(one.answer) })}{"type":"assist`);
    const read = e2e.readConversation(path.join(dir, 'abc.jsonl'));
    assert(read.has(one.answer) && !read.has(two.answer) && same(read.versions, ['1.2.3']), 'then it does, with the version that wrote it, and a half-written last line does no harm');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }

  process.stdout.write('\nthe planted break\n');
  const checks = (bad) => ({ checks: [{ label: 'x', ok: true }, ...bad.map(([label, detail]) => ({ label, detail, ok: false }))] });
  const seen = [e2e.PLANTED, `${e2e.NOT_FOUND} with session ID`];
  assert(e2e.plantedVerdict(checks([seen])) === null, 'is right when exactly the check it spoils fails, with Claude Code\'s own words');
  assert(/should fail exactly/.test(e2e.plantedVerdict(checks([[e2e.PLANTED, 'an empty pane']]))), 'is wrong when it fails for another reason');
  assert(/nothing/.test(e2e.plantedVerdict(checks([]))), 'is wrong when nothing fails: the check can\'t see the break');
  assert(/other/.test(e2e.plantedVerdict(checks([seen, ['other', '']]))), 'is wrong when something else fails too');
  assert(/did not finish/.test(e2e.plantedVerdict({ error: 'threw', checks: [] })), 'is wrong when the launch didn\'t finish');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-resume.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-claude-resume\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-resume: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
