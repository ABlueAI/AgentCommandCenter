'use strict';
// Run: node app/e2e-real-codex-pane.test.js
//
// S74: the parts of app/e2e/real-codex-pane.js that need no window and no Codex: how a request is
// read, the stand-in service (who it refuses, where it listens), the environment the pane gets (no
// real login or address may reach it), Codex's config, and the pin.

const fs = require('fs');
const http = require('http');
const path = require('path');
const e2e = require('./e2e/real-codex-pane.js');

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
const user = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const where = user('<environment_context>\n  <cwd>/work/alpha</cwd>\n</environment_context>');

async function main() {
  process.stdout.write('\nwhat a request holds\n');
  const read = e2e.readRequest({ input: [where, user(e2e.TURN.prompt)] });
  assert(read.ours && read.cwd === '/work/alpha', 'our prompt, and the folder it was sent from');
  assert(!e2e.readRequest({ input: [where, user(`Generate a title for: ${e2e.TURN.prompt}`)] }).ours, 'a request that only quotes the prompt (the session\'s title) is not the prompt');
  assert(!e2e.readRequest({ input: [] }).ours && !e2e.readRequest({}).ours && e2e.readRequest(null).cwd === null, 'and neither is an empty one');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/responses`;
    assert(/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(s.url), `it listens on this machine only (${s.url})`);
    assert((await ask(url, {})).status === 401 && (await ask(url, { login: 'another' })).status === 401, 'a request without this run\'s login is refused');
    assert((await ask(url, { login: s.login, body: 'not json' })).status === 400 && s.problems.length === 3, 'so is a body that is not JSON, and each refusal is on record, which fails the e2e check');
    assert((await ask(`${s.url}/models`, { login: s.login, method: 'GET' })).status === 404 && s.other.join() === 'GET /v1/models', 'any other address is not found, and is printed at the end');
    const ok = await ask(url, { login: s.login, body: JSON.stringify({ input: [where, user(e2e.TURN.prompt)] }) });
    const events = ok.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert(events[0].type === 'response.created' && events[1].item.content[0].text === e2e.TURN.answer && events[2].type === 'response.completed', 'the prompt gets its answer, as a whole stream');
    await ask(url, { login: s.login, body: JSON.stringify({ input: [user('a title')] }) });
    assert(s.turns.join() === '/work/alpha' && s.problems.length === 3, 'only the prompt is counted, with its folder');
  } finally { await s.stop(); }
  assert(await ask(`${s.url}/responses`, { login: s.login }).then(() => false, () => true), 'once stopped, nothing listens there');

  process.stdout.write('\nthe pane\'s environment and Codex\'s config\n');
  const env = e2e.codexEnv({ Path: 'C:\\old', OPENAI_API_KEY: 'real', codex_home: 'C:\\real', HTTPS_PROXY: 'http://real', KEEP: 'kept' }, { login: 'made-up-x' }, 'C:\\pinned', 'C:\\run\\.codex');
  assert(!Object.values(env).some((v) => /real/.test(v)), 'no login, folder or proxy of this machine is passed on, whatever its spelling');
  assert(env.CODEX_HOME === 'C:\\run\\.codex' && !('codex_home' in env), 'Codex is told this run\'s own folder, in the panes too');
  assert(env[e2e.LOGIN_KEY] === 'made-up-x' && env.KEEP === 'kept', 'only the made-up login is added');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH === `C:\\pinned${path.delimiter}C:\\old`, 'the pinned Codex comes first on the one PATH');
  const config = e2e.codexConfig('http://127.0.0.1:1/v1', ['C:\\A', 'C:\\A', 'c:\\a'], true);
  const quiet = e2e.quietConfig(true);
  assert(quiet.top.join() === 'check_for_update_on_startup = false' && quiet.tables.join() === '[analytics],enabled = false' && [...quiet.top, quiet.tables.join('\n')].every((l) => config.includes(l)), 'every Codex of the run has its update check and usage reports off, the planted break\'s too');
  assert(config.split("[projects.'").length === 3 && config.includes("[projects.'C:\\A']") && config.includes('base_url = "http://127.0.0.1:1/v1"'), 'each folder is trusted once, and the service is the stand-in');
  assert(!config.includes('daemon_auto_start') && e2e.codexConfig('u', [], false).includes('[features]\ndaemon_auto_start = false'), 'nothing about the background server is changed on Windows, the machine that counts');
  assert(e2e.ready('› Ask Codex to do anything ? for shortcuts') && ['', 'Ask Codex to do anything Background server has incompatible feature settings', 'Ask Codex to do anything Update available', '1. Sign in with ChatGPT'].every((t) => !e2e.ready(t)), 'an input box with a question over it is not ready');
  let refused = false;
  try { e2e.codexConfig('u', ["it's"]); } catch (e) { refused = /does not fit a TOML literal/.test(e.message); }
  assert(refused, 'a folder name that would break the config is refused');
  assert(e2e.appsFeature('apps_x   stable  false\napps     stable             true\r\n') === true && e2e.appsFeature('apps  stable  false\n') === false && e2e.appsFeature('plugins stable true') === null, 'the "apps" line is read, and a missing one is not taken for off');

  process.stdout.write('\nthe pin\n');
  const readJson = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = readJson('package.json').dependencies['@openai/codex'];
  const lock = Object.entries(readJson('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Codex version (${version})`);
  assert(lock.some(([k]) => k.endsWith('codex-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@openai/codex') && (p.version === version || p.version.startsWith(`${version}-`))
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@openai/codex/')), 'the lockfile holds only Codex at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-codex-pane.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-codex-pane\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-codex-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
