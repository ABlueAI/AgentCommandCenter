'use strict';
// Run: node app/e2e-real-claude-own-servers.test.js
//
// S96: the parts of app/e2e/real-claude-own-servers.js that need no Claude Code: that a launch can only
// talk to the stand-in, what is asked for and answered, the pin, the workflow, and that each check
// fails on the fault it is there for.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-own-servers.js');
const { buildPtyEnv } = require('./pty-env');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const launch = (id) => e2e.LAUNCHES.find((l) => l.id === id);
const no = (tool) => ({ error: true, text: `Error: ${e2e.NO_TOOL}: ${tool}` });
const yes = { error: false, text: 'the made-up server answered' };

// What a launch looks like when everything is right.
function good(id) {
  const l = launch(id);
  const calls = e2e.callsOf(l);
  const own = e2e.OWN[l.pane];
  const reader = l.pane === 'page-reader';
  const answer = reader ? { error: true, text: '### Error\nError: Browser "x" is not installed' } : { error: false, text: '{"paused":true}' };
  const seen = {
    code: 0, out: '', problems: [], calls, reached: {}, paused: !reader, servers: [{ name: own.server, status: 'connected' }],
    offered: [...(reader ? ['Read', 'Write'] : ['Read', 'Grep']), ...e2e.TOOLS_DUE[l.pane]], results: [answer, ...e2e.PLACES.map((p) => no(e2e.toolIn[p]))],
  };
  if (l.planted === 'apps-on') { for (const p of e2e.PLACES) seen.reached[p] = 3; seen.results = [answer, yes, yes, yes]; }
  if (l.planted === 'no-token') { seen.servers[0].status = 'failed'; seen.paused = false; seen.results[0] = no(own.tool); }
  return seen;
}
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(launch(id), seen).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nnothing but the stand-in\n');
  const env = e2e.cleanEnv({ Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', ANTHROPIC_BASE_URL: 'real', claude_code_oauth_token: 'real', CCR_X: 'real', GH_TOKEN: 'real', GIT_CONFIG_COUNT: 'real', https_proxy: 'real', UserProfile: 'real', NODE_OPTIONS: 'real', AWS_ACCESS_KEY_ID: 'real', KEEP: 'kept' }, 'C:\\h', 'C:\\bin');
  assert(!Object.values(env).includes('real') && env.KEEP === 'kept' && env.PATH === `C:\\bin${path.delimiter}C:\\old`, 'no login, address, proxy or profile of this machine is passed on; the rest is');
  const calls = e2e.callsOf(launch('composer'));
  const s = await e2e.startService(calls);
  const ask = (login, body) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: JSON.stringify(body) });
  const mcp = async (name, body) => { const r = await fetch(s.serverUrl(name), { method: 'POST', body: JSON.stringify(body) }); return r.status === 200 ? (await r.json()).result : r.status; };
  const result = (n, text = 'x') => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] });
  try {
    // The Page Reader's environment is an allowlist that drops every one of these, so they go in last.
    const fenced = buildPtyEnv({ baseEnv: { ...env, ANTHROPIC_BASE_URL: 'other', HTTPS_PROXY: 'other' }, fencedRole: true, videoScout: false, paneStatusEnv: {} });
    const plain = buildPtyEnv({ baseEnv: env, fencedRole: false, videoScout: false, paneStatusEnv: {} });
    const last = [fenced, plain].map((x) => e2e.launchEnv(x, s, true));
    assert(!('ANTHROPIC_BASE_URL' in fenced) && /^http:\/\/127\.0\.0\.1:\d+$/.test(s.url) && s.login.startsWith('made-up-')
      && last.every((x) => x.ANTHROPIC_BASE_URL === s.url && x.ANTHROPIC_AUTH_TOKEN === s.login), 'both panes get the stand-in\'s address on this machine and its made-up login, also the one whose environment is an allowlist');
    assert(last.every((x) => x.HTTPS_PROXY === 'http://127.0.0.1:9' && x.HTTP_PROXY === x.HTTPS_PROXY && x.NO_PROXY === '127.0.0.1'), 'and every other address goes to a closed port');
    const source = fs.readFileSync(path.join(__dirname, 'e2e', 'real-claude-own-servers.js'), 'utf8');
    assert((source.match(/helpers\.spawn\(/g) || []).length === 1 && /const clean = launchEnv\(env, service\);/.test(source) && /helpers\.spawn\(file, args, \{ cwd, env: clean,/.test(source), 'and Claude Code is started in one place only, with that environment');
    assert(last[1].CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1' && !('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' in e2e.launchEnv(plain, s, false)), 'on Windows a pane keeps Mako\'s subprocess scrub');
    assert((await ask('another', {})).status === 401 && s.state.problems.length === 1, 'it refuses a request without this run\'s login, and remembers it');
    const events = (await (await ask(s.login, { model: 'm', tools: [{ name: 'Read' }], messages: [result(0, 'seen')] })).text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[1].content_block.name === e2e.toolIn.user && events.at(-1).type === 'message_stop' && s.state.offered.join() === 'Read' && s.state.results[0].text === 'seen', 'it streams the next request whole, and keeps the tools offered and the results');
    assert((await mcp('user', { id: 1, method: 'initialize', params: {} })).capabilities.tools && await mcp('user', { method: 'notifications/initialized' }) === 202 && (await mcp('user', { id: 2, method: 'tools/list' })).tools[0].name === 'touch' && s.state.reached.user === 3, 'a planted server answers as a real one does, and every request to it is counted');
  } finally { await s.stop(); }

  process.stdout.write('\nwhat is asked for\n');
  assert(e2e.LAUNCHES.every((l) => e2e.callsOf(l).map((c) => c.tool).join() === [e2e.OWN[l.pane].tool, ...e2e.PLACES.map((p) => e2e.toolIn[p])].join()), 'Mako\'s own server first, then a tool of every planted one');
  assert(e2e.answerFor({ messages: [] }, calls).tool === e2e.OWN.composer.tool && e2e.answerFor({ messages: [0, 1, 2, 3].map((n) => result(n)) }, calls).text === 'Done, made up.', 'one after another, then the end');
  assert(Object.entries(e2e.OWN).every(([pane, o]) => e2e.TOOLS_DUE[pane].includes(o.tool)), 'each call is one of the tools that pane is given');

  const code = e2e.mainLaunchCode();
  assert(code.FENCED_ROLES.has('page-reader') && typeof code.buildAgentCommand === 'function' && typeof code.appsOffDefinition === 'function', 'main.js\'s own launch code can still be read here');
  // The check carries a detector that calls every text clean, so Mako itself may never load it
  // (composer/inspector-rig.test.js keeps the Composer's rig out the same way).
  const loaders = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) { if (!['node_modules', '.git', '.worktrees', 'dist', 'source-material'].includes(f.name)) walk(path.join(dir, f.name)); continue; }
      if (!f.name.endsWith('.js') || f.name.endsWith('.test.js')) continue;
      if (/(require|import)\b[^;\n]*['"`/]real-claude-own-servers/.test(fs.readFileSync(path.join(dir, f.name), 'utf8'))) loaders.push(f.name);
    }
  })(__dirname);
  assert(loaders.length === 0 && !Object.keys(e2e).some((k) => /detector/i.test(k)), `no app file loads this check, and it doesn't hand out its stand-in detector (${loaders.join(', ') || 'none'})`);

  process.stdout.write('\nthe checks\n');
  for (const l of e2e.LAUNCHES) assert(bad(l.id, () => {}).length === 0, `${l.id}: all pass when everything is right`);
  for (const id of ['page-reader', 'composer']) {
    assert(only(bad(id, (x) => { x.servers[0].status = 'failed'; }), 'Mako\'s own server is loaded'), `${id}: fails when Mako's own server did not start`);
    assert(only(bad(id, (x) => { x.servers.push({ name: 'planted_user', status: 'failed' }); }), 'Mako\'s own server is loaded'), `${id}: or another one is loaded beside it`);
    assert(only(bad(id, (x) => { x.offered.pop(); }), 'its tools are there'), `${id}: fails when one of its tools is missing`);
    assert(only(bad(id, (x) => { x.offered.push(e2e.toolIn.plugin); }), 'its tools are there'), `${id}: or a planted one is there`);
    assert(only(bad(id, (x) => { x.results[0] = no('x'); }), 'a call reaches'), `${id}: fails when the call never got to the server`);
    assert(only(bad(id, (x) => { x.reached.plugin = 1; }), 'no server of the user'), `${id}: fails when one planted server is only asked for its tools`);
    assert(only(bad(id, (x) => { x.results[1] = { error: true, text: 'requires approval' }; }), 'the user\'s server'), `${id}: fails when a planted tool exists and was only refused`);
    assert(only(bad(`planted-${id}-apps-on`, (x) => { delete x.reached.project; }), 'with the switch taken out, the project\'s'), `planted-${id}-apps-on: fails when taking the switch out doesn't bring a server back`);
  }
  assert(only(bad('page-reader', (x) => { x.results[0] = { error: true, text: '[fence-outside-sandbox] refused' }; }), 'a call reaches'), 'fails when the fence answered, not Playwright');
  assert(only(bad('composer', (x) => { x.paused = false; }), 'a call reaches'), 'fails when "pause all" was answered but Mako did not pause');
  assert(only(bad('planted-no-token', (x) => { x.servers[0].status = 'connected'; }), 'without the pane\'s token'), 'fails when the Composer\'s server loads without the token');
  assert(only(bad('planted-no-token', (x) => { x.servers = []; }), 'without the pane\'s token'), 'or was never tried at all');
  assert(only(bad('planted-no-token', (x) => { x.paused = true; }), 'without the pane\'s token'), 'or a call without the token still paused Mako');
  assert(only(bad('planted-no-token', (x) => { x.results[0] = yes; }), 'without the pane\'s token'), 'or was answered');
  assert(only(bad('composer', (x) => { x.servers = null; }), 'Mako\'s own server is loaded'), 'fails when Claude Code never said what it loaded');
  assert(only(bad('composer', (x) => { x.code = null; }), 'Claude Code asked'), 'fails when Claude Code had to be stopped');
  assert(only(bad('composer', (x) => { x.problems = ['x']; }), 'Claude Code asked'), 'fails when the stand-in got a request it should not have');
  assert(bad('composer', (x) => { x.results.pop(); }).length === 2, 'fails when a tool was never answered');

  process.stdout.write('\nthe pin and the workflow\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-own-servers.yml'), 'utf8');
  assert((workflow.match(/npm ci --ignore-scripts/g) || []).length === 2 && /node app\/e2e\/real-claude-own-servers\.js/.test(workflow), 'CI installs with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-own-servers: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
