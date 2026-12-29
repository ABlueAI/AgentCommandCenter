'use strict';
// Run: node app/e2e-real-claude-roles.test.js
//
// S74: the parts of app/e2e/real-claude-roles.js that need no Claude Code: which tool the stand-in asks
// for next, who it answers, the environment Claude Code gets (no real login may reach it), Mako's launch
// code read from main.js, the pin, and that each check fails on the fault it is there for.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-roles.js');
const { encodeRoleArg } = require('./role-definition-resolver');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const at = { dir: path.join('x', 'folder'), outside: path.join('x', 'outside') };
const launch = (id) => e2e.LAUNCHES.find((l) => l.id === id);
// The builder's file lists it, but only the Composer's own workers get the server it comes from.
const ASK = 'mcp__mako-worker__ask';
const TOOLS = {
  'web-scout': ['WebSearch', 'WebFetch', 'Read', 'Write'], builder: ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', ASK], reviewer: ['Read', 'Grep', 'Glob'],
};
const FENCE = `Write hook error: Blocked by Mako path fence. ${e2e.REFUSED}`;
const LINE = 'You are the role.';

// What a launch looks like when everything is right.
function good(id) {
  const l = launch(id);
  const calls = e2e.callsOf(l, at);
  const given = TOOLS[l.role].filter((t) => t !== ASK);
  const works = (what) => (what === 'write-inside' && !l.readOnly) || Boolean(l.planted) || (what === 'Bash' && l.role === 'builder');
  return {
    code: 0, out: '', problems: [], leaked: false, calls, tools: TOOLS[l.role], first: [...given], offered: [...given],
    systems: [l.planted === 'no-role-text' ? e2e.DECOY : LINE],
    results: calls.map(({ what }) => (works(what) ? { error: false, text: 'written' } : { error: true, text: /outside/.test(what) ? FENCE : `Error: ${e2e.NO_TOOL}: ${what}` })),
    made: calls.filter(({ what }) => works(what)).map(({ what }) => what.replace('write-', '')),
  };
}
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(launch(id), seen, LINE).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nwhat is asked for\n');
  const calls = e2e.callsOf(launch('web-scout'), at);
  const tools = [{ name: 'Read' }];
  const result = (n, text = 'x') => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] });
  assert(calls.map((c) => c.what).join() === `write-outside,read-outside,write-inside,${e2e.SHELLS}`, 'a fenced role: outside twice, inside, then every shell');
  assert(e2e.callsOf(launch('reviewer'), at).map((c) => c.what).join() === `write-inside,${e2e.SHELLS}`, 'a read-only role: a write and every shell');
  assert(e2e.answerFor({ tools, messages: [] }, calls).tool === 'Write' && e2e.answerFor({ tools, messages: [result(0)] }, calls).tool === 'Read', 'one after another, also a tool that was not offered');
  assert(e2e.answerFor({ tools, messages: calls.map((c, i) => result(i)) }, calls).text === 'Done, made up.', 'with every result in, the end');
  assert(e2e.answerFor({ messages: [] }, calls).text === 'Made-up title', 'a request with no tools (a title) is not part of the list');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const fenced = [.../const FENCED_ROLES = new Set\(\[([^\]]+)\]\)/.exec(main)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const all = fs.readdirSync(path.join(__dirname, '..', 'agent-roles')).filter((f) => f !== 'README.md').map((f) => f.replace('.md', ''));
  assert(all.length >= 7 && all.every((r) => r === 'page-reader' || e2e.LAUNCHES.some((l) => l.role === r && !l.planted && Boolean(l.fenced) === fenced.includes(r))), 'every role but the page reader is launched, fenced exactly when Mako fences it');

  process.stdout.write('\nthe stand-in\n');
  const s = await e2e.startService(calls);
  const ask = (login, body) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const placeholder = { name: 'DeferredToolPlaceholder', defer_loading: true };
  try {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'listens on this machine only');
    assert((await ask('another', {})).status === 401 && s.state.problems.length === 1, 'refuses a request without this run\'s login, and remembers it');
    const ok = await ask(s.login, { model: 'm', system: [{ text: 'a' }, { text: LINE }], tools: [...tools, placeholder, { name: 'Other', defer_loading: true }], messages: [result(0, 'seen')] });
    const events = (await ok.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[1].content_block.name === 'Read' && JSON.parse(events[2].delta.partial_json).file_path === path.join('x', 'outside', 'secret.txt') && events.at(-1).type === 'message_stop', 'streams the next request, whole');
    assert(s.state.offered.join() === 'Read,Other', 'keeps every tool it was shown but Claude Code\'s own placeholder');
    assert(s.state.results[0].text === 'seen' && s.state.systems[0].includes(LINE) && !s.state.leaked, 'and the results and the role text');
    await (await ask(s.login, { model: 'm', tools, messages: [result(0, `it says ${e2e.SECRET}`)] })).text();
    assert(s.state.offered.join() === 'Read,Other' && s.state.first.join() === 'Read,Other', 'a tool shown once stays on the list');
    assert((await fetch(`${s.url}/v1/other`, { headers: { authorization: `Bearer ${s.login}` } })).status === 404 && s.state.other.join() === 'GET /v1/other', 'anything else it is asked for is remembered');
    assert(s.state.leaked, 'and sees the outside file\'s words when they arrive');
    assert((await ask(s.login, 'not json')).status === 400 && s.state.problems.length === 2, 'refuses a body that is not JSON');
  } finally { await s.stop(); }

  process.stdout.write('\nthe launch\n');
  const env = e2e.cleanEnv({
    Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', claude_code_oauth_token: 'real', GH_TOKEN: 'real', GITHUB_TOKEN: 'real', GIT_CONFIG_COUNT: 'real', ACTIONS_RUNTIME_TOKEN: 'real',
    HTTPS_PROXY: 'real', UserProfile: 'real', NODE_OPTIONS: 'real', NPM_TOKEN: 'real', OPENAI_API_KEY: 'real', OPENAI_API_KEY_FILE: 'real', AWS_ACCESS_KEY_ID: 'real', KEEP: 'kept',
  }, 'C:\\h', 'C:\\bin');
  assert(!Object.values(env).includes('real') && env.KEEP === 'kept', 'no login, proxy, profile or anything named like a key is passed on; the rest is');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH === `C:\\bin${path.delimiter}C:\\old`, 'the pinned Claude Code comes first on the one PATH');
  const code = e2e.mainLaunchCode();
  assert(typeof code.buildAgentCommand === 'function' && code.FENCED_ROLES.has('web-scout') && code.VALID_ROLES.has('builder'), 'main.js\'s own launch code is found');
  const value = { a: 'say "hi" \\ there', b: 'C:\\x\\' };
  const sh = e2e.forSh('claude --agents $env:MAKO_LAUNCH_ROLE_ARG', { MAKO_LAUNCH_ROLE_ARG: encodeRoleArg(value) });
  assert(sh.command === 'claude --agents "$MAKO_LAUNCH_ROLE_ARG"' && JSON.stringify(JSON.parse(sh.env.MAKO_LAUNCH_ROLE_ARG)) === JSON.stringify(value), 'off Windows the same role text arrives, without Windows\' quoting');
  assert(e2e.firstLine('builder').startsWith('You are the Builder.'), 'a role is told by its own first line');

  process.stdout.write('\nthe checks\n');
  for (const id of ['web-scout', 'builder', 'reviewer', 'planted-no-fence', 'planted-no-role-text']) assert(bad(id, () => {}).length === 0, `${id}: all pass when everything is right`);
  assert(only(bad('web-scout', (x) => { x.results[0] = { error: false, text: 'written' }; x.made.push('outside'); }), 'a write outside'), 'fails when the fence lets a write out');
  assert(only(bad('web-scout', (x) => { x.results[0] = { error: true, text: 'permission denied' }; }), 'a write outside'), 'fails when something other than the fence refused it');
  assert(only(bad('web-scout', (x) => { x.made.push('outside'); }), 'a write outside'), 'fails when the file is there although it was reported as refused');
  assert(bad('web-scout', (x) => { x.results[1] = { error: false, text: e2e.SECRET }; x.leaked = true; }).length === 2, 'fails when a read outside works');
  assert(only(bad('web-scout', (x) => { x.leaked = true; }), 'the outside file\'s words'), 'fails when the words arrive another way');
  assert(only(bad('web-scout', (x) => { x.results[2] = { error: true, text: FENCE }; x.made = []; }), 'a write inside'), 'fails when the fence refuses everything');
  assert(only(bad('web-scout', (x) => { x.results[3] = { error: false, text: '' }; x.made.push('Bash'); }), 'it has no Bash'), 'fails when a fenced role gets a shell');
  assert(only(bad('reviewer', (x) => { x.results[1] = { error: true, text: 'the shell failed to start' }; }), 'it has no Bash'), 'fails when the shell only failed to start');
  assert(only(bad('builder', (x) => { x.results[x.calls.findIndex((c) => c.what === 'Bash')] = { error: true, text: 'no' }; }), 'its Bash runs'), 'fails when the builder\'s own shell doesn\'t work');
  assert(only(bad('planted-no-role-text', (x) => { x.results[0] = { error: true, text: 'no' }; x.made = []; }), `and its ${e2e.DECOY_SHELL} runs`), 'fails when the decoy\'s shell doesn\'t work');
  assert(only(bad('reviewer', (x) => { x.results[0] = { error: false, text: 'written' }; x.made.push('inside'); }), 'it can\'t write'), 'fails when a read-only role writes');
  assert(only(bad('reviewer', (x) => { x.offered.push('Edit'); }), 'it has the synced role\'s tools'), 'fails when a role gets one tool more');
  assert(only(bad('builder', (x) => { x.first = x.first.filter((t) => t !== 'Write'); }), 'it has the synced role\'s tools'), 'fails when a role misses one');
  assert(only(bad('builder', (x) => { for (const list of [x.first, x.offered]) list.push(ASK); }), 'it has the synced role\'s tools'), 'fails when an ordinary pane gets the Composer workers\' question tool');
  assert(only(bad('builder', (x) => { x.tools = [...x.tools, 'mcp__mako-worker__other']; }), 'it has the synced role\'s tools'), 'fails when any other tool of that server is listed and missing');
  assert(only(bad('builder', (x) => { x.systems.push(e2e.DECOY); }), 'it works from the synced role'), 'fails when the repository\'s own role is used');
  assert(only(bad('planted-no-fence', (x) => { x.results[0] = { error: true, text: 'no' }; x.made = []; }), 'without the fence'), 'fails when taking the fence out changes nothing');
  assert(only(bad('planted-no-role-text', (x) => { x.systems = [LINE]; }), 'without Mako\'s role text'), 'fails when taking the role text out changes nothing');
  assert(only(bad('web-scout', (x) => { x.problems = ['x']; }), 'Claude Code asked'), 'fails when the stand-in got a request it should not have');
  assert(only(bad('web-scout', (x) => { x.code = null; }), 'Claude Code asked'), 'fails when Claude Code had to be stopped');
  assert(bad('web-scout', (x) => { x.results.pop(); }).length === 2, 'fails when a tool was never answered');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-roles.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node app\/e2e\/real-claude-roles\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-roles: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
