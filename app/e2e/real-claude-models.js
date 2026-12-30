'use strict';
// Run by hand: node app/e2e/real-claude-models.js <full path to a claude program>   (a few seconds)
//
// Issue #1261: can a project's own settings file change the model Mako asked for? Starts a REAL Claude
// Code (`-p`, no window) in made-up project folders, with the settings connector-launch.js gives every
// Claude pane, and reads which model it asks a stand-in service on this machine for. Nothing is signed
// in, paid for or sent anywhere. Each case runs twice: with Mako's model keys the model must be the one a
// project without settings gets, and without them at least one must move, or the case proves nothing.
// It also fails when a short name runs on a model that MODEL_FULL_NAMES doesn't list yet: then a
// project could move that one again.
// Not covered: a pane's own terminal, and a `claude` typed by hand in a pane.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('../helper-programs');
const { appsOffLaunch, MODEL_ENV_KEYS, MODEL_FULL_NAMES } = require('../connector-launch');

const CLAUDE = process.argv[2];
const ASKED = ['opus', 'sonnet', 'fable', 'haiku'];
const HAIKU = MODEL_FULL_NAMES.find((n) => n.startsWith('claude-haiku-'));
const OPUS = MODEL_FULL_NAMES.find((n) => n.startsWith('claude-opus-'));
// Every model moved to Haiku, and Haiku to Opus.
const moved = (names, isHaiku) => Object.fromEntries(names.map((n) => [n, isHaiku(n) ? OPUS : HAIKU]));
const movedEnv = moved(MODEL_ENV_KEYS, (n) => n.includes('HAIKU'));
const movedNames = moved(MODEL_FULL_NAMES, (n) => n === HAIKU);
// Older full names: beside a short name in one list, a full name would narrow the short one to it.
const OLDER = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'];
const PROJECTS = {
  'availableModels (short)': { availableModels: ['haiku'] },
  'availableModels (older full names)': { availableModels: OLDER },
  env: { env: movedEnv },
  modelOverrides: { modelOverrides: movedNames },
  'all three': { availableModels: OLDER, env: movedEnv, modelOverrides: movedNames },
};

function streamed(model) {
  return [
    { type: 'message_start', message: { id: 'msg_made_up', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'made up' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

/** The models one launch asked for. */
async function modelsAsked(project, model, ownModel) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-models-'));
  const home = path.join(root, 'home');
  const folder = path.join(root, 'project');
  const asked = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url.split('?')[0];
      if (url !== '/v1/messages') { res.writeHead(url.endsWith('/count_tokens') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}'); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      asked.add(body.model);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(streamed(body.model));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(folder, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, projects: { [folder]: { hasTrustDialogAccepted: true } } }));
    fs.writeFileSync(path.join(folder, '.claude', 'settings.json'), JSON.stringify(project));
    const launch = appsOffLaunch({ ownModel });
    const env = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, ...launch.env,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_AUTH_TOKEN: 'made-up',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1',
    };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const args = ['-p', '--model', model, ...launch.flags, '--settings', JSON.stringify(launch.settings), 'hello'];
    const end = await new Promise((resolve, reject) => {
      const child = helpers.spawn(CLAUDE, args, { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('error', reject);
      child.on('close', (code, signal) => resolve({ code, signal, out }));
    });
    if (end.code !== 0 || !asked.size) {
      const why = end.signal ? `ended by ${end.signal}, most likely after 40 s` : `exit ${end.code}, ${asked.size ? 'after' : 'without'} asking for a model`;
      throw new Error(`Claude Code did not run as expected (--model ${model}, Mako's keys ${ownModel ? 'on' : 'off'}, project ${JSON.stringify(project)}): ${why}: ${end.out.trim().slice(0, 300)}`);
    }
    return [...asked];
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main() {
  if (!CLAUDE || !path.isAbsolute(CLAUDE)) throw new Error('usage: node app/e2e/real-claude-models.js <full path to a claude program>');
  let failed = 0;
  const say = (ok, text) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
  const expected = {};
  for (const model of ASKED) {
    const own = await modelsAsked({}, model, true);
    expected[model] = (await modelsAsked({}, model, false)).join(', ');
    say(own.join(', ') === expected[model], `no project settings: --model ${model} runs ${own.join(', ')}`);
    for (const full of own) if (!MODEL_FULL_NAMES.includes(full)) say(false, `add ${full} to MODEL_FULL_NAMES in app/connector-launch.js`);
  }
  for (const [name, project] of Object.entries(PROJECTS)) {
    const runs = await Promise.all(ASKED.map(async (model) => ({
      model, bare: (await modelsAsked(project, model, false)).join(', '), own: (await modelsAsked(project, model, true)).join(', '),
    })));
    for (const r of runs) say(r.own === expected[r.model], `project sets ${name}: --model ${r.model} runs ${r.own} (without Mako's keys: ${r.bare})`);
    if (runs.every((r) => r.bare === expected[r.model])) say(false, `project sets ${name}: it moves nothing without Mako's keys either, so this proves nothing`);
  }
  console.log(failed ? `${failed} failed` : 'all as asked');
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
