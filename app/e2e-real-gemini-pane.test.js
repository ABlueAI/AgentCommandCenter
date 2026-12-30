'use strict';
// Run: node app/e2e-real-gemini-pane.test.js
//
// S74: the parts of app/e2e/real-gemini-pane.js that need no window and no Gemini CLI: how a request is
// read, the stand-in service (who it refuses, where it listens), the environment the pane gets (no real
// key or address may reach it), and the pin.

const fs = require('fs');
const http = require('http');
const path = require('path');
const e2e = require('./e2e/real-gemini-pane.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function ask(url, { method = 'POST', key, body = '{}' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: key ? { 'x-goog-api-key': key } : {} }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : body);
  });
}
const user = (...texts) => ({ role: 'user', parts: texts.map((text) => ({ text })) });
const model = { role: 'model', parts: [{ text: 'an answer' }] };

async function main() {
  process.stdout.write('\nwhat is pasted, and what a request holds\n');
  const text = e2e.pasted('x');
  assert(text.startsWith('!') && /\n\n\t/.test(text) && !/\r/.test(text) && text.split('\n').length <= 5, 'the text has each part a plain paste got wrong ("!" first, empty lines, a tab), in lines Gemini shows');
  assert(e2e.pasted('x', e2e.MORE).split('\n').length === 5 + e2e.MORE, 'and once with many more lines');
  assert(e2e.newestMessage({ contents: [user('the folder', 'older'), model, user('where', text)] }) === text, 'the newest message is read as it was sent');
  assert([null, {}, { contents: [] }, { contents: [model] }, { contents: [{ role: 'user' }] }].every((b) => e2e.newestMessage(b) === null), 'a request without one gives none');

  process.stdout.write('\nthe stand-in service\n');
  const s = await e2e.startService();
  try {
    const url = `${s.url}/v1beta/models/made-up-1.0:streamGenerateContent?alt=sse`;
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), `it listens on this machine only (${s.url})`);
    assert((await ask(url, {})).status === 403 && (await ask(url, { key: 'another' })).status === 403, 'a request without this run\'s key is refused');
    assert((await ask(url, { key: s.key, body: 'not json' })).status === 400 && s.problems.length === 3, 'so is a body that is not JSON, and each refusal is on record, which fails the e2e check');
    assert((await ask(`${s.url}/v1beta/models`, { key: s.key, method: 'GET' })).status === 404 && s.other.join() === 'GET /v1beta/models', 'any other address is not found, and is printed at the end');
    const ok = await ask(url, { key: s.key, body: JSON.stringify({ contents: [user(text)] }) });
    assert(ok.status === 200 && JSON.parse(ok.text.replace(/^data: /, '')).candidates[0].content.parts[0].text === e2e.ANSWER, 'a prompt gets its answer');
    const small = await ask(url.replace(/stream.*/, 'generateContent'), { key: s.key, body: JSON.stringify({ contents: [user(text)] }) });
    assert(small.status === 200 && s.turns.length === 1 && s.turns[0].text === text && s.problems.length === 3, 'only a prompt is counted, not the CLI\'s own small questions');
  } finally { await s.stop(); }
  assert(await ask(s.url, { key: s.key }).then(() => false, () => true), 'once stopped, nothing listens there');

  process.stdout.write('\nthe pane\'s environment\n');
  const env = e2e.geminiEnv({ Path: 'C:\\old', GEMINI_API_KEY: 'real', google_api_key: 'real', GOOGLE_CLOUD_PROJECT: 'real', HTTPS_PROXY: 'http://real', http_proxy: 'http://real', ALL_PROXY: 'http://real', no_proxy: 'real', GCLOUD_PROJECT: 'real', cloudsdk_config: 'real', CI: 'real', GITHUB_ACTIONS: 'real', KEEP: 'kept' }, { key: 'made-up-x', url: 'http://127.0.0.1:1' }, 'C:\\pinned', 'C:\\run');
  assert(!Object.values(env).some((v) => /real/.test(v)), 'no key, project or proxy of this machine is passed on, nor that it is a CI machine, whatever the spelling');
  assert(env.GEMINI_API_KEY === 'made-up-x' && env.GOOGLE_GEMINI_BASE_URL === 'http://127.0.0.1:1' && env.GEMINI_CLI_HOME === 'C:\\run' && env.KEEP === 'kept', 'only the made-up key, the stand-in and this run\'s own folder are added');
  assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH === `C:\\pinned${path.delimiter}C:\\old`, 'the pinned Gemini CLI comes first on the one PATH');
  assert(e2e.SETTINGS.privacy.usageStatisticsEnabled === false && e2e.SETTINGS.general.enableAutoUpdate === false, 'the CLI\'s own usage reports and updates are off');

  process.stdout.write('\nthe pin\n');
  const readJson = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = readJson('package.json').dependencies['@google/gemini-cli'];
  const lock = Object.entries(readJson('package-lock.json').packages).filter(([k]) => k);
  const needed = lock.filter(([, p]) => !p.optional);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Gemini CLI version (${version})`);
  assert(needed.length === 1 && needed[0][0] === 'node_modules/@google/gemini-cli' && needed[0][1].version === version
    && lock.every(([, p]) => /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/')), 'the lockfile needs only that package, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-gemini-pane.yml'), 'utf8');
  assert(/npm ci --ignore-scripts --omit=optional/.test(workflow) && /node e2e\/real-gemini-pane\.js/.test(workflow), 'CI installs it with no install script and no optional package, and runs the check');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-gemini-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
