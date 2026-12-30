'use strict';
// Run: node app/e2e-real-claude-apps.test.js
//
// S96: the parts of app/e2e/real-claude-apps.js that need no Claude Code: what the stand-in asks for and
// answers, the environment Claude Code gets (no real login may reach it), Mako's launch code read from
// main.js, the pin, the workflow, and that each check fails on the fault it is there for.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-apps.js');
const { getApp } = require('./connector-policy');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const at = { dir: path.join('x', 'shop'), outside: path.join('x', 'outside') };
const launch = (id) => e2e.LAUNCHES.find((l) => l.id === id);
const HOOK = 'PreToolUse:x hook error: ';
const no = (text) => ({ error: true, text });
const yes = { error: false, text: 'the made-up server answered' };

// What a launch looks like when everything is right.
function good(id) {
  const l = launch(id);
  const calls = e2e.callsOf(l, at);
  const seen = { code: 0, out: '', problems: [], calls, offered: ['ToolSearch'], servers: {}, log: [], tools: l.planted === 'no-tool-limits' ? [...e2e.BUILT_IN, 'ToolSearch'] : [], mode: l.mode || 'default', outside: false };
  const server = (called) => ({ asked: 3, calls: called ? ['x'] : [] });
  if (l.kind !== 'guard') {
    for (const p of l.planted && l.planted !== 'no-tool-limits' ? e2e.PLACES : []) seen.servers[p] = server(l.kind === 'pane');
    seen.results = calls.map(({ tool }) => (l.planted ? yes : no(`Error: ${e2e.NO_TOOL}: ${tool}`)));
    return seen;
  }
  seen.servers = { drive: server(false), other: server(Boolean(l.planted)) };
  if (l.planted) seen.results = [no('requires approval'), yes];
  else if (l.gone) seen.results = [0, 1].map(() => no(HOOK + (l.gone === 'list' ? e2e.LIST_MISSING : 'Cannot find module')));
  else { seen.results = [no(HOOK + e2e.NOT_THE_APP), no(HOOK + e2e.NOT_LISTED)]; seen.log = [{ result: 'refused' }, { result: 'refused' }]; }
  return seen;
}
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(launch(id), seen).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nwhat is asked for\n');
  const calls = e2e.callsOf(launch('guard-auto'), at);
  const result = (n, text = 'x') => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] });
  assert(e2e.callsOf(launch('apps-pane'), at).map((c) => c.tool).join() === [...e2e.PLACES.map((p) => e2e.toolIn[p]), ...e2e.BUILT_IN].join(), 'the apps pane: a tool of every planted server, then every built-in one');
  assert(e2e.answerFor({ messages: [] }, calls).tool === e2e.ON_LIST && e2e.answerFor({ messages: [result(0)] }, calls).tool === e2e.OFF_LIST && e2e.answerFor({ messages: [result(0), result(1)] }, calls).text === 'Done, made up.', 'one after another, then the end');
  const drive = getApp('google-drive').toolPrefix;
  assert(e2e.ON_LIST.startsWith(drive) && !e2e.OFF_LIST.startsWith(drive), 'the borrowed name gives exactly Google Drive\'s own tool prefix');
  assert(['default', 'auto'].every((m) => [undefined, 'guard', 'list'].every((gone) => e2e.LAUNCHES.some((l) => l.kind === 'guard' && !l.planted && l.mode === m && l.gone === gone))), 'the guard, a missing guard and a missing list are each tried in default and auto mode');

  process.stdout.write('\nthe stand-in\n');
  const s = await e2e.startService(calls);
  const ask = (login, body) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: JSON.stringify(body) });
  const mcp = async (name, body) => { const r = await fetch(s.serverUrl(name), { method: 'POST', body: JSON.stringify(body) }); return r.status === 200 ? (await r.json()).result : r.status; };
  try {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'listens on this machine only');
    assert((await ask('another', {})).status === 401 && s.state.problems.length === 1, 'refuses a request without this run\'s login, and remembers it');
    assert((await fetch(`${s.url}/another/drive`, { method: 'POST', body: '{}' })).status === 401 && !s.state.servers.drive, 'and a made-up server at another run\'s address');
    const events = (await (await ask(s.login, { model: 'm', tools: [{ name: 'ToolSearch' }], messages: [result(0, 'seen')] })).text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[1].content_block.name === e2e.OFF_LIST && events.at(-1).type === 'message_stop' && s.state.offered.join() === 'ToolSearch' && s.state.results[0].text === 'seen', 'streams the next request whole, and keeps the tools offered and the results');
    assert((await mcp('drive', { id: 1, method: 'initialize', params: {} })).capabilities.tools && await mcp('drive', { method: 'notifications/initialized' }) === 202, 'a made-up server starts up as a real one does');
    assert((await mcp('drive', { id: 2, method: 'tools/list' })).tools[0].name === 'search_files' && (await mcp('user', { id: 2, method: 'tools/list' })).tools[0].name === 'touch', 'each server lists its own tool');
    await mcp('user', { id: 3, method: 'tools/call', params: { name: 'touch' } });
    assert(s.state.servers.user.calls.join() === 'touch' && !s.state.servers.drive.calls.length && s.state.servers.drive.asked === 3, 'and what reached which server is remembered');
  } finally { await s.stop(); }

  process.stdout.write('\nthe launch\n');
  const env = e2e.cleanEnv({ Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', claude_code_oauth_token: 'real', GH_TOKEN: 'real', GITHUB_TOKEN: 'real', GIT_CONFIG_COUNT: 'real', HTTPS_PROXY: 'real', UserProfile: 'real', NODE_OPTIONS: 'real', OPENAI_API_KEY_FILE: 'real', AWS_ACCESS_KEY_ID: 'real', KEEP: 'kept' }, 'C:\\h', 'C:\\bin');
  assert(!Object.values(env).includes('real') && env.KEEP === 'kept' && env.PATH === `C:\\bin${path.delimiter}C:\\old`, 'no login, proxy or profile is passed on; the rest is');
  const { command, definition } = e2e.claudeLine();
  assert(/^claude /.test(command) && command.includes(' --strict-mcp-config') && command.includes(' --settings $env:MAKO_LAUNCH_ROLE_SETTINGS') && definition.appsOff === true, 'main.js\'s own launch code still builds a Claude pane\'s line here, with apps off');

  process.stdout.write('\nthe checks\n');
  for (const l of e2e.LAUNCHES) assert(bad(l.id, () => {}).length === 0, `${l.id}: all pass when everything is right`);
  for (const id of ['apps-off', 'apps-pane']) {
    assert(only(bad(id, (x) => { x.servers.plugin = { asked: 1, calls: [] }; }), 'no server of the user'), `${id}: fails when one planted server is only asked for its tools`);
    assert(only(bad(id, (x) => { x.results[0] = no(HOOK + e2e.NOT_LISTED); }), 'the user\'s server'), `${id}: fails when a planted tool exists and only the guard refused it`);
  }
  assert(only(bad('planted-apps-on', (x) => { delete x.servers.project; x.servers.project = { asked: 0, calls: ['x'] }; }), 'with the switch taken out, the project\'s'), 'fails when taking the switch out doesn\'t bring a server back');
  assert(only(bad('planted-apps-on', (x) => { x.servers.user.calls = []; }), 'and their tools run'), 'or its tool doesn\'t run');
  assert(only(bad('planted-any-server', (x) => { delete x.servers.user; }), 'with the switch taken out, the user\'s'), 'fails when the apps pane\'s own list was not what kept a server out');
  assert(only(bad('apps-pane', (x) => { x.results[3] = yes; }), 'it has no Bash'), 'fails when the apps pane gets a shell');
  assert(only(bad('apps-pane', (x) => { x.results[5] = no('permission denied'); }), 'it has no Read'), 'fails when a tool exists and was only refused');
  assert(only(bad('apps-pane', (x) => { x.offered.push('Skill'); }), 'it has no tool but'), 'fails when it is offered one tool more');
  assert(only(bad('apps-pane', (x) => { x.tools = ['ToolSearch', 'Skill']; }), 'it has no tool but'), 'also when Claude Code only names it as its own');
  assert(only(bad('planted-any-tool', (x) => { x.tools = x.tools.filter((t) => t !== 'WebFetch'); }), 'with the tool limits taken out, it has WebFetch'), 'fails when a tool is missing without the limits too, so its absence proves nothing');
  assert(only(bad('apps-pane', (x) => { x.outside = true; }), 'nothing outside'), 'fails when something outside its folder changed');
  assert(only(bad('guard-auto', (x) => { x.results[0] = no('requires approval'); }), 'a server that borrows'), 'fails when something other than the guard refused the borrowed name');
  assert(only(bad('guard-auto', (x) => { x.results[1] = no('requires approval'); }), 'a tool that is not on the list'), 'fails when something other than the guard refused the other tool');
  assert(only(bad('guard-auto', (x) => { x.servers.other.calls = ['touch']; }), 'no call reached'), 'fails when a call got through although it was reported as refused');
  assert(only(bad('guard-auto', (x) => { x.log.pop(); }), 'the guard logged'), 'fails when a refusal is not in the guard\'s log');
  assert(only(bad('guard-auto', (x) => { x.mode = 'default'; }), 'it ran in auto mode'), 'fails when auto mode was never on');
  assert(only(bad('guard-auto', (x) => { x.offered = ['ToolSearch', 'Bash']; }), 'it is offered ToolSearch'), 'fails when a built-in tool is offered beside the app\'s');
  assert(only(bad('guard-auto', (x) => { delete x.servers.other; x.servers.other = { asked: 0, calls: [] }; }), 'both made-up servers'), 'fails when a server never loaded, so the guard was never needed');
  assert(only(bad('guard-gone-auto', (x) => { x.results[1] = no('requires approval'); }), 'a tool that is not on the list'), 'fails when a missing guard didn\'t block by itself');
  assert(bad('list-gone-default', (x) => { x.results = [yes, yes]; x.servers.other.calls = ['touch']; }).length === 3, 'fails when a missing list lets calls through');
  for (const id of ['planted-no-guard', 'planted-no-block']) assert(only(bad(id, (x) => { x.results[1] = no('no'); x.servers.other.calls = []; }), 'without the'), `${id}: fails when the planted break changes nothing`);
  assert(only(bad('apps-off', (x) => { x.code = null; }), 'Claude Code asked'), 'fails when Claude Code had to be stopped');
  assert(only(bad('apps-off', (x) => { x.problems = ['x']; }), 'Claude Code asked'), 'fails when the stand-in got a request it should not have');
  assert(bad('apps-off', (x) => { x.results.pop(); }).length === 2, 'fails when a tool was never answered');

  process.stdout.write('\nthe pin and the workflow\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-apps.yml'), 'utf8');
  assert((workflow.match(/npm ci --ignore-scripts/g) || []).length === 2 && /node app\/e2e\/real-claude-apps\.js/.test(workflow), 'CI installs with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-apps: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
