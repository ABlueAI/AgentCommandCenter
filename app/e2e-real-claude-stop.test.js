'use strict';
// Run: node app/e2e-real-claude-stop.test.js
//
// S74: the parts of app/e2e/real-claude-stop.js that need no window and no Claude Code: which answer a
// request gets, the stand-in service (who it refuses, where it listens, and that it sees an answer
// being dropped), the environment the pane gets (no real login or address may reach it), the planted
// break's verdict, and the pin.

const fs = require('fs');
const http = require('http');
const path = require('path');
const e2e = require('./e2e/real-claude-stop.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// dropAfter: let go of the answer once it holds these words, as a stopped Claude Code does.
function ask(url, { method = 'POST', login, body = '{}', dropAfter }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: login ? { authorization: `Bearer ${login}` } : {} }, (res) => {
      let text = '';
      res.on('error', () => {});
      res.on('data', (d) => { text += d; if (dropAfter && text.includes(dropAfter)) { req.destroy(); resolve({ status: res.statusCode, text }); } });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : body);
  });
}

const P = e2e.PROMPTS;
const user = (content) => ({ role: 'user', content });
const tools = [{ name: 'Read' }, { name: 'Bash' }];
const answer = (...messages) => e2e.answerFor({ tools, messages });

async function main() {
  process.stdout.write('\nwhich answer a request gets\n');
  const denied = answer(user(P.denied));
  assert(denied.name === 'denied' && denied.kind === 'tool' && denied.tool === 'Bash' && denied.command === e2e.COMMANDS.denied, 'the first prompt gets a command to ask about');
  assert(e2e.answerFor({ tools: [{ name: 'PowerShell' }], messages: [user(P.denied)] }).tool === 'PowerShell', 'through whichever shell tool Claude Code has');
  assert(e2e.answerFor({ tools: [{ name: 'Read' }], messages: [user(P.denied)] }).name === 'no shell tool was offered', 'and with none, that is on the record, not a silent text');
  assert(answer(user(P.endless)).kind === 'endless', 'the story has no end');
  assert(answer(user([{ type: 'text', text: P.endless }, { type: 'text', text: '[Request interrupted by user]' }, { type: 'text', text: P.afterPause }])).name === 'afterPause', 'a stopped prompt sharing a message with the next one doesn\'t hide it');
  assert(answer(user(P.running), user([{ type: 'tool_result', content: 'x' }])).name === 'went on by itself', 'a command\'s result with no new prompt is Claude Code going on by itself');
  assert(answer(user('something else')).name === 'none of this run\'s prompts' && answer().name === 'none of this run\'s prompts', 'and other words, or none, are named too');
  const title = { system: [{ type: 'text', text: `${e2e.TITLE_WORDS} so the user can pick it out.` }], messages: [user(P.denied)] };
  assert(e2e.answerFor(title).turn === false && e2e.answerFor(title).name === 'title', 'a request for the session\'s title, known by its own words, is not a turn');
  assert([null, { messages: [user(P.denied)] }, { ...title, system: 'You are Claude Code.' }].every((b) => e2e.answerFor(b).turn && e2e.answerFor(b).name === 'a request with no tools'), 'any other request with no tools is one, so it fails the step it comes in');
  const after = (turns, titles) => e2e.nothingMore({ turns, titles: Array(titles).fill('title') }, ['denied'], 1);
  assert(after(['denied'], 1) && after(['denied'], 2), 'after a stop, one more request for a title is still "nothing more"');
  assert(!after(['denied'], 3) && !after(['denied', 'went on by itself'], 1) && !after(['denied', 'a request with no tools'], 1), 'a second title, or any turn, is not');
  assert(Object.keys(P).every((a) => Object.keys(P).every((b) => a === b || !P[a].includes(P[b]))), 'no prompt holds another one');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/v1/messages?beta=true`;
    const turn = (name) => JSON.stringify({ model: 'm', tools, messages: [user(P[name])] });
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), `it listens on this machine only (${s.url})`);
    assert((await ask(url, {})).status === 401 && (await ask(url, { login: 'another' })).status === 401, 'a request without this run\'s login is refused');
    assert((await ask(url, { login: s.login, body: 'not json' })).status === 400, 'a body that is not JSON is refused');
    assert(s.problems.length === 3, 'each refusal is on its record, which fails the e2e check');
    assert((await ask(`${s.url}/v1/other`, { login: s.login })).status === 404 && s.other.join() === 'POST /v1/other', 'any other address is not found, and kept to be printed');
    const got = await ask(url, { login: s.login, body: turn('last') });
    const events = got.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[0].type === 'message_start' && events[events.length - 1].type === 'message_stop' && events[2].delta.text === e2e.ANSWERS.last, 'a prompt gets its own answer, as a whole stream');
    assert(!s.endless.dropped, 'which is not counted as a dropped one');
    const story = await ask(url, { login: s.login, body: turn('endless'), dropAfter: 'part 2,' });
    assert(!/message_stop/.test(story.text), 'the story goes on and on');
    for (let i = 0; i < 50 && !s.endless.dropped; i++) await new Promise((r) => setTimeout(r, 100));
    const { parts } = s.endless;
    assert(s.endless.dropped && parts >= 2, 'and the service sees it when the reader lets go');
    await new Promise((r) => setTimeout(r, 600));
    assert(s.endless.parts === parts, 'then it sends no more of it');
    assert(s.turns.join() === 'last,endless', 'every prompt is on the record, in order');
    await ask(url, { login: s.login, body: JSON.stringify({ model: 'm', system: e2e.TITLE_WORDS, messages: [user(P.last)] }) });
    assert(s.turns.length === 2 && s.titles.length === 1, 'a request for a title is kept apart, and counted');
  } finally { await s.stop(); }
  assert(await ask(`${s.url}/v1/messages`, { login: s.login }).then(() => false, () => true), 'once stopped, nothing listens there');

  process.stdout.write('\nthe pane\'s environment\n');
  const base = {
    Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', anthropic_base_url: 'https://real', CLAUDE_CODE_OAUTH_TOKEN: 'real', CLAUDECODE: '1',
    HTTPS_PROXY: 'http://proxy', no_proxy: 'x', KEEP: 'kept',
    GH_TOKEN: 'real', AWS_PROFILE: 'real', OPENAI_API_KEY: 'real', my_password: 'real',
  };
  const env = e2e.claudeEnv(base, { url: 'http://127.0.0.1:1', login: 'made-up-x' }, 'C:\\pinned');
  assert(!Object.values(env).some((v) => /real/.test(v)), 'no Claude login or address, and nothing named as a key, is passed on, whatever its spelling');
  assert(env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:1' && env.ANTHROPIC_AUTH_TOKEN === 'made-up-x', 'only the stand-in\'s');
  assert(!Object.keys(env).some((k) => /proxy/i.test(k)), 'and no proxy, so a request to this machine stays on it');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH.startsWith(`C:\\pinned${path.delimiter}`) && env.PATH.endsWith('C:\\old'), 'the pinned Claude Code comes first on the one PATH');
  assert(env.DISABLE_AUTOUPDATER === '1' && env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '1' && env.CLAUDE_CODE_MAX_RETRIES === '0', 'and it neither updates itself, nor calls anything else, nor tries again');
  assert(env.KEEP === 'kept', 'everything else is left as it was');

  process.stdout.write('\nthe planted break\n');
  const checks = (...bad) => ({ checks: [{ label: 'x', ok: true }, ...bad.map((label) => ({ label, ok: false, detail: '' }))] });
  assert(e2e.plantedVerdict(checks(e2e.PLANTED)) === null, 'is right when exactly the check it spoils fails');
  assert(/nothing/.test(e2e.plantedVerdict(checks())), 'is wrong when nothing fails: the check can\'t see the break');
  assert(/other/.test(e2e.plantedVerdict(checks(e2e.PLANTED, 'other'))), 'is wrong when something else fails too');
  assert(/did not finish/.test(e2e.plantedVerdict({ error: 'threw', checks: [] })), 'is wrong when the launch didn\'t finish');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-stop.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-claude-stop\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-stop: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
