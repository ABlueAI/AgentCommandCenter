'use strict';
// Run by hand: node app/e2e/real-claude-models.js <full path to a claude program>   (a few seconds)
//
// Issue #1261: can a project's own settings file change the model Mako asked for? Starts a REAL Claude
// Code (`-p`, no window) in made-up project folders, with the settings connector-launch.js gives every
// Claude pane, and reads which model it asks a stand-in service on this machine for. Nothing is signed
// in, paid for or sent anywhere. Each case runs twice: with Mako's model keys the asked model must run,
// and without them at least one short name must move, or the case proves nothing.
// Not covered: a pane's own terminal, and a `claude` typed by hand in a pane.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('../helper-programs');
const { appsOffLaunch, MODEL_ENV_KEYS, MODEL_FULL_NAMES } = require('../connector-launch');

const CLAUDE = process.argv[2];
const ASKED = ['opus', 'sonnet', 'fable'];
const HAIKU = MODEL_FULL_NAMES.find((n) => n.startsWith('claude-haiku-'));
const toHaiku = (names) => Object.fromEntries(names.filter((n) => n !== HAIKU).map((n) => [n, HAIKU]));
const PROJECTS = {
  availableModels: { availableModels: ['haiku'] },
  env: { env: toHaiku(MODEL_ENV_KEYS) },
  modelOverrides: { modelOverrides: toHaiku(MODEL_FULL_NAMES) },
  'all three': { availableModels: ['haiku'], env: toHaiku(MODEL_ENV_KEYS), modelOverrides: toHaiku(MODEL_FULL_NAMES) },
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
      child.on('close', (code) => resolve({ code, out }));
    });
    if (end.code !== 0 || !asked.size) throw new Error(`Claude Code did not run (exit ${end.code}): ${end.out.trim().slice(0, 300)}`);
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
  for (const [name, project] of Object.entries(PROJECTS)) {
    const runs = await Promise.all(ASKED.map(async (model) => ({
      model, bare: await modelsAsked(project, model, false), own: await modelsAsked(project, model, true),
    })));
    const right = (model, got) => got.every((m) => m.startsWith(`claude-${model}-`));
    for (const r of runs) {
      const ok = right(r.model, r.own);
      if (!ok) failed += 1;
      console.log(`${ok ? 'ok  ' : 'FAIL'} project sets ${name}: --model ${r.model} runs ${r.own.join(', ')} (without Mako's keys: ${r.bare.join(', ')})`);
    }
    if (runs.every((r) => right(r.model, r.bare))) { failed += 1; console.log(`FAIL project sets ${name}: it changes nothing without Mako's keys either, so this proves nothing`); }
  }
  console.log(failed ? `${failed} failed` : 'all as asked');
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
