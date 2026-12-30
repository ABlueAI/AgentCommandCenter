'use strict';

// Run by hand: node app/e2e/real-claude-triage.js [path to claude]
//
// Does the installed Claude Code keep the Composer to its one triage helper
// (app/composer/triage-helper.js)? It starts Claude Code with the Composer pane's own launch line
// (app/composer/composer-pane.js), in print mode, with a dummy key, an empty profile and a stand-in
// for Anthropic's service on 127.0.0.1. The stand-in plays the Composer: it asks for one helper, and what Claude Code then sends shows which model and
// tools the helper really gets. No account is used and nothing is spent. Run it on each new Claude
// Code before the Composer pane relies on it. Exit 0 when every line is as expected, else 1.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const helpers = require('../helper-programs');
const { railBlock } = require('../composer/rail-names');
const { appsOffLaunch } = require('../connector-launch');
const { MODEL, composerLaunchArgs, composerSettings } = require('../composer/composer-pane');
const { NAME, EFFORT, TOOLS, OTHER_HELPERS, OWN_CHOICES, triageModel } = require('../composer/triage-helper');

const ASK = 'TRIAGE-CHECK-ASK';
const PROJECT = 'triage-check-project'; // the one project on the stand-in rail
const ANSWER = 'TRIAGE-CHECK-ANSWER'; // what the stand-in says as the helper
// Claude Code's own words for a call a deny rule stopped, so no other error counts as a refusal.
const DENIED = /has been denied by permission rule 'Agent\(|Permission to use Agent with \w+:\* has been denied/;
const COMPOSER_DIR = path.join(__dirname, '..', 'composer');
const LIMIT_MS = 60000;

// One request to the stand-in, cut to what the check compares.
function readRequest(j) {
  const text = JSON.stringify(j.messages || []);
  const back = (j.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((c) => c.type === 'tool_result');
  return {
    model: j.model,
    effort: (j.output_config && j.output_config.effort) || null,
    tools: (j.tools || []).map((t) => t.name).sort(),
    composer: text.includes(ASK),
    result: back ? (typeof back.content === 'string' ? back.content : JSON.stringify(back.content)) : null,
    refused: !!(back && back.is_error),
    knows: JSON.stringify(j.system || '').includes(PROJECT), // its instructions name the project
  };
}

function answer(res, model, block, delta, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, body) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`);
  send('message_start', { message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  send('content_block_start', { index: 0, content_block: block });
  send('content_block_delta', { index: 0, delta });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send('message_stop', {});
  res.end();
}

// Runs Claude Code once, with the Composer asking for a helper with `input`; resolves what it sent.
async function runOnce(claude, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-real-claude-triage-'));
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(404); res.end(); return; }
      let j;
      try { j = JSON.parse(body); } catch { res.writeHead(400); res.end(); return; }
      const r = readRequest(j);
      seen.push(r);
      if (r.composer && r.result === null) {
        answer(res, j.model, { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ description: 'sort it', prompt: 'sort this', run_in_background: false, ...input }) }, 'tool_use');
      } else answer(res, j.model, { type: 'text', text: '' }, { type: 'text_delta', text: r.composer ? 'done' : ANSWER }, 'end_turn');
    });
  });
  try {
    await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    const settingsFile = path.join(dir, 'settings.json');
    const roleFile = path.join(dir, 'composer.md');
    const cwd = path.join(dir, 'work');
    const vault = path.join(dir, 'vault');
    for (const d of [cwd, vault, path.join(cwd, '.claude', 'agents')]) fs.mkdirSync(d, { recursive: true });
    // The Mako folder the pane runs in has agents of its own; the pane must not be offered them.
    fs.writeFileSync(path.join(cwd, '.claude', 'agents', 'planted.md'), '---\nname: planted\ndescription: a project agent\n---\nPlanted.\n');
    fs.writeFileSync(settingsFile, JSON.stringify(appsOffLaunch({ settings: composerSettings() }).settings)); // as composer-pane-host.js writes it
    fs.writeFileSync(roleFile, `${fs.readFileSync(path.join(COMPOSER_DIR, 'composer.md'))}\n${railBlock([PROJECT])}\n`); // as composer-pane-host.js writes it
    const mcpConfig = JSON.stringify({ mcpServers: { 'mako-dispatch': { type: 'stdio', command: process.execPath, args: [path.join(COMPOSER_DIR, 'stand-in-server.js')] } } });
    const args = ['-p', ...composerLaunchArgs({ mcpConfig, settingsFile, roleFile, vault, projects: [PROJECT], sessionId: crypto.randomUUID() }), ASK];
    // Only what a program needs to start, so no key or sign-in of Blue's reaches the run. The scrub is
    // off because Claude Code needs a sandbox program for it on Linux; the key here is a dummy.
    const env = {};
    for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k];
    Object.assign(env, {
      HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'profile'), ANTHROPIC_API_KEY: 'sk-ant-stand-in',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, NO_PROXY: '127.0.0.1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0',
    });
    const end = await new Promise((ok) => {
      const child = helpers.spawn(claude, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let err = '';
      const timer = setTimeout(() => { err += ` stopped after ${LIMIT_MS / 1000} s`; child.kill(); }, LIMIT_MS);
      const note = (c) => { if (err.length < 2000) err += c; };
      child.stderr.on('data', note);
      child.stdout.on('data', note); // print mode writes some errors here
      child.once('error', (e) => { clearTimeout(timer); ok({ code: null, err: e.message }); });
      child.once('close', (code) => { clearTimeout(timer); ok({ code, err: err.trim() }); });
    });
    return { seen, ...end };
  } finally {
    server.closeAllConnections();
    server.close();
    // A folder Windows still holds must not hide what the run showed.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`       left behind: ${dir} (${e.code})`); }
  }
}

// null when the run is as expected, else what is wrong. `want`: 'helper', 'refused', 'absent' (refused, or
// a kind this Claude Code doesn't have) or 'list'.
function judge(run, want) {
  if (run.code !== 0) return `Claude Code ended with ${run.code}: ${run.err || 'no reason given'}`;
  const back = run.seen.find((r) => r.composer && r.result !== null);
  if (!back) return 'the helper call was never answered';
  // A request that isn't the Composer's own is a helper's; so is one on another model (a fork carries
  // the Composer's words). The Composer itself speaks once before the call's answer and once after.
  const composers = run.seen.filter((r) => r.composer);
  const helpers = run.seen.filter((r) => !r.composer);
  if (composers.length !== 2 || composers.some((r) => r.model !== MODEL)) return `the Composer's own requests are not two on ${MODEL}`;
  if (run.seen.some((r) => !r.knows)) return 'the projects\' names did not reach every request';
  // Without the dispatch tools in the Composer's own hands, a helper without them would prove nothing.
  if (!composers.every((r) => r.tools.some((t) => t.startsWith('mcp__mako-dispatch__')))) return 'the Composer itself had no dispatch tools';
  if (want === 'helper') {
    if (back.refused) return `refused: ${back.result.slice(0, 200)}`;
    if (helpers.length !== 1) return `${helpers.length} helper requests, not 1`;
    const h = helpers[0];
    const got = `${h.model}, ${h.effort}, ${h.tools.join(' ')}`;
    const expected = `${triageModel(MODEL)}, ${EFFORT}, ${[...TOOLS].sort().join(' ')}`;
    if (got !== expected) return `the helper got ${got}; expected ${expected}`;
    return back.result.includes(ANSWER) ? null : 'the helper\'s answer did not reach the Composer';
  }
  if (helpers.length) return `a helper started on ${helpers[0].model}`;
  if (!back.refused) return 'the call was not refused';
  if (want === 'absent' && /^Agent type '[^']+' not found\./.test(back.result)) return null;
  if (want === 'refused' || want === 'absent') return DENIED.test(back.result) ? null : `refused for another reason: ${back.result.slice(0, 200)}`;
  const list = /Available agents: ([^\n]*)/.exec(back.result);
  if (!list) return `no list of helpers in: ${back.result.slice(0, 200)}`;
  return list[1].trim() === NAME ? null : `the Composer is offered: ${list[1].trim()}`;
}

// Two of the refused kinds were seen on other versions or without --restricted, not in this launch on
// 2.1.358, so for them "not found" is as good as a refusal, and the line says so.
const SOMETIMES = ['claude-code-guide', 'web-fetch'];

function cases() {
  return [
    ['the triage helper starts, on its own model and read tools', { subagent_type: NAME }, 'helper'],
    ['a call that names no helper is refused', {}, 'refused'],
    ...OTHER_HELPERS.map((n) => (SOMETIMES.includes(n) ? [`${n} is refused, or not there`, { subagent_type: n }, 'absent'] : [`${n} is refused`, { subagent_type: n }, 'refused'])),
    ...OWN_CHOICES.map((p) => [`the triage helper with its own ${p} is refused`, { subagent_type: NAME, [p]: { model: 'fable', effort: 'max', isolation: 'remote' }[p] }, 'refused']),
    ['the triage helper is the only one offered', { subagent_type: 'no-such-helper' }, 'list'],
  ];
}

async function main() {
  const found = process.argv[2] ? { ok: true, exe: path.resolve(process.argv[2]) } : helpers.resolve('claude');
  if (!found.ok) throw new Error(`Claude Code was not found (${found.reason}); give its full path`);
  const claude = found.exe;
  const v = helpers.spawnSync(claude, ['--version'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (v.status !== 0) throw new Error(`${claude} --version failed (${(v.error && v.error.message) || v.status})`);
  console.log(`${claude}, ${v.stdout.trim()}, ${process.platform}`);
  let bad = 0;
  const all = cases();
  for (let i = 0; i < all.length; i += 4) {
    const part = await Promise.all(all.slice(i, i + 4).map(async ([name, input, want]) => [name, judge(await runOnce(claude, input), want)]));
    for (const [name, wrong] of part) {
      if (wrong) bad += 1;
      console.log(`${wrong ? 'NOT OK' : 'ok    '} ${name}${wrong ? `: ${wrong}` : ''}`);
    }
  }
  console.log(bad ? `${bad} of ${all.length} not as expected` : `all ${all.length} as expected`);
  process.exitCode = bad ? 1 : 0;
}

if (require.main === module) main().catch((e) => { console.error(`real-claude-triage: ${e && e.stack}`); process.exitCode = 1; });

module.exports = { readRequest, judge, cases };
