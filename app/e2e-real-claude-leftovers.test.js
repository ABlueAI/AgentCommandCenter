'use strict';
// Run: node app/e2e-real-claude-leftovers.test.js
//
// S74: the parts of app/e2e/real-claude-leftovers.js that need no window and no Claude Code: which answer
// a request gets, the stand-in service (who it refuses, where it listens), the environment the pane gets
// (no real login or address may reach it), how a server is known to run, the verdict, and the pin.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('./helper-programs.js');
const e2e = require('./e2e/real-claude-leftovers.js');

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
async function until(test) { for (let i = 0; i < 100; i++) { if (await test()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; }

const P = e2e.PROMPTS;
const user = (content) => ({ role: 'user', content });
const result = user([{ type: 'tool_result', content: 'x' }]);
const answer = (...messages) => e2e.answerFor({ tools: [{ name: 'Read' }, { name: 'Bash' }, { name: 'PowerShell' }], messages });

async function main() {
  process.stdout.write('\nwhich answer a request gets\n');
  const bg = answer(user(P.background));
  assert(bg.tool === 'Bash' && bg.input.run_in_background === true, 'the first prompt gets a server started with the shell tool\'s own background');
  assert(answer(user(P.background), result).text === e2e.DONE.background, 'its result gets the closing words');
  const loose = answer(user(P.background), result, user(P.cutloose));
  assert(loose.tool === 'Bash' && !loose.input.run_in_background && / &$/.test(loose.input.command), 'the second prompt gets a command that lets go of its server, and not the tool\'s own background');
  assert(answer(user(P.background), result, user(P.cutloose), result).text === e2e.DONE.cutloose, 'and its result its own closing words');
  assert(answer(user(P.background), result, user([{ type: 'text', text: P.cutloose }])).name === 'cutloose', 'a prompt given in parts is known too');
  const ps = e2e.answerFor({ tools: [{ name: 'PowerShell' }], messages: [user(P.cutloose)] });
  assert(ps.tool === 'PowerShell' && /^Start-Process /.test(ps.input.command), 'with PowerShell as the only shell tool, its own words are used');
  assert(e2e.answerFor({ tools: [{ name: 'Read' }], messages: [user(P.background)] }).name === 'no shell tool was offered', 'with none, that is on the record');
  assert(answer(user('something else')).name === 'none of this run\'s prompts' && answer().name === 'none of this run\'s prompts' && e2e.answerFor(null).name === 'no tools', 'other words, none, or no tools get a plain text');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/v1/messages?beta=true`;
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'it listens on this machine only');
    assert((await ask(url, {})).status === 401 && (await ask(url, { login: 'another' })).status === 401, 'a request without this run\'s login is refused');
    assert((await ask(url, { login: s.login, body: 'not json' })).status === 400 && s.problems.length === 3, 'so is a body that is not JSON, and each refusal is on its record');
    assert((await ask(`${s.url}/v1/other`, { login: s.login })).status === 404 && s.other.join() === 'POST /v1/other', 'any other address is not found, and kept to be printed');
    const got = await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', tools: [{ name: 'Bash' }], messages: [user(P.background)] }) });
    const events = got.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[0].type === 'message_start' && events[events.length - 1].type === 'message_stop' && JSON.parse(events[2].delta.partial_json).command === e2e.INPUTS.Bash.background.command, 'a prompt gets its command, as a whole stream');
    assert(s.answers.join() === 'background' && [...s.tools].join() === 'Bash', 'and it is on the record with its tool');
  } finally { await s.stop(); }

  process.stdout.write('\nthe pane\'s environment\n');
  const base = {
    Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', anthropic_base_url: 'https://real', CLAUDE_CODE_OAUTH_TOKEN: 'real', CLAUDECODE: '1',
    HTTPS_PROXY: 'http://proxy', no_proxy: 'x', KEEP: 'kept', GH_TOKEN: 'real', AWS_PROFILE: 'real', OPENAI_API_KEY: 'real', my_password: 'real',
    MY_APIKEY: 'real', GH_PAT: 'real', DB_PASSWD: 'real', DATABASE_URL: 'real', SSH_AUTH_SOCK: 'real',
  };
  const env = e2e.claudeEnv(base, { url: 'http://127.0.0.1:1', login: 'made-up-x' }, 'C:\\pinned');
  assert(!Object.values(env).some((v) => /real/.test(v)) && !Object.keys(env).some((k) => /proxy/i.test(k)), 'no Claude login or address, no proxy, and nothing named as a key is passed on, whatever its spelling');
  assert(env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:1' && env.ANTHROPIC_AUTH_TOKEN === 'made-up-x' && env.KEEP === 'kept', 'only the stand-in\'s, with everything else as it was');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH.startsWith(`C:\\pinned${path.delimiter}`), 'the pinned Claude Code comes first on the one PATH');

  process.stdout.write('\na server, running and gone\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-leftover-'));
  fs.copyFileSync(path.join(__dirname, 'e2e', 'stubs', 'leftover-server.js'), path.join(dir, 'server.js'));
  assert(e2e.serverOf(dir, 'background') === null, 'a server that has not started has written nothing');
  const child = helpers.spawn(process.execPath, [path.join(dir, 'server.js'), 'background'], { stdio: 'ignore', windowsHide: true });
  try {
    assert(await until(() => e2e.serverOf(dir, 'background')), 'one that has started says where it is');
    const me = e2e.serverOf(dir, 'background');
    assert(me.pid === child.pid && me.startedBy === process.pid && await e2e.look(me) === 'itself', 'and is seen running');
    assert(await e2e.look({ ...me, pid: me.pid + 1 }) === 'gone', 'another program on its port is not taken for it');
    child.kill();
    assert(await until(async () => await e2e.look(me) === 'gone'), 'once ended, it is seen gone');
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  // A program that never answers, or breaks off: not a reason to call it gone, nor to end it.
  for (const [what, answerer] of [['never answers', () => {}], ['breaks the connection off', (req) => req.socket.resetAndDestroy()]]) {
    const odd = http.createServer(answerer);
    await new Promise((r) => odd.listen(0, '127.0.0.1', r));
    assert(await e2e.look({ kind: 'background', pid: 1, port: odd.address().port }) === 'unclear', `one that ${what} is neither gone nor surely itself`);
    odd.closeAllConnections(); odd.close();
  }

  process.stdout.write('\nthe verdict\n');
  const good = { pane: { background: false, cutloose: true }, quit: { background: false, cutloose: true }, planted: { background: true, cutloose: true } };
  assert(e2e.judge(good).length === 0, 'the background server gone twice, and living on in the planted run, is right');
  assert(e2e.judge({ ...good, pane: { background: true } }).length === 1 && e2e.judge({ ...good, quit: { background: true } }).length === 1, 'living on after either end is wrong');
  assert(e2e.judge({ ...good, planted: { background: false } }).length === 1, 'and so is a planted run that sees nothing');
  const early = e2e.judge({ ...good, pane: undefined, quit: {} });
  assert(early.length === 2 && early.every((w) => /nothing was measured/.test(w)) && e2e.judge({}).length === 3, 'a run that stopped earlier is never right, and never said to have left a server');
  assert(e2e.judge({ ...good, pane: { background: false, cutloose: false } }).length === 0, 'the cut-loose server is not judged either way (issue #1244)');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-leftovers.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-claude-leftovers\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-leftovers: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
