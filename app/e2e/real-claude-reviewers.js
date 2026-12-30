'use strict';

// Run by hand: node app/e2e/real-claude-reviewers.js [path to claude]
//
// Does the installed Claude Code keep a Composer worker to the read-only reviewers
// (app/composer/lane-reviewers.js)? It starts Claude Code as a worker's builder in print mode, with a
// dummy key, an empty profile and a stand-in for Anthropic's service on 127.0.0.1. The stand-in plays the
// worker and asks for one helper; what Claude Code then sends shows what really started. No account
// is used and nothing is spent. Run it on each new Claude Code before workers rely on it.
// Exit 0 when every line is as expected, else 1.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const helpers = require('../helper-programs');
const { appsOffLaunch } = require('../connector-launch');
const { withDenyRules } = require('../composer/lane-receipt');
const { workerDenyRules } = require('../composer/dispatch-policy');
const { createRoleDefinitionResolver } = require('../role-definition-resolver');
const { withReviewers, decodeRoleArg, REVIEWERS, READ_TOOLS, MODEL, EFFORT } = require('../composer/lane-reviewers');

const ROOT = path.join(__dirname, '..', '..');
const ASK = 'REVIEW-CHECK-ASK';
const ANSWER = 'REVIEW-CHECK-ANSWER';
const READER = Object.freeze([...READ_TOOLS].sort());
// Every field of a call to the Agent tool that Mako has judged; a new one may need a deny rule.
const KNOWN_FIELDS = Object.freeze(['description', 'effort', 'isolation', 'model', 'prompt', 'run_in_background', 'subagent_type']);
const RULES = 'REVIEW-CHECK-CLAUDE-MD';
// Settings on the PC and in the project that must not change the model or effort of a reviewer.
const OVERRIDES = Object.freeze({ CLAUDE_CODE_SUBAGENT_MODEL: 'haiku', ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-haiku-4-5', CLAUDE_CODE_EFFORT_LEVEL: 'low' });
const LIMIT_MS = 60000;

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

// One run: the worker asks for a helper with `input`. `reviewers: []` is the builder as it is today.
// `wide`: the project's own pr-reviewer has no tool list and picks Haiku, as if a worker had changed it.
// `project`: more of the project's own settings. `opus`: the worker itself runs on `opus`, with none of the
// planted settings, which would hide a move caused by the launch.
async function runOnce(claude, input, { reviewers = REVIEWERS, wide = false, project: more = {}, opus = false } = {}) {
  const planted = opus ? {} : OVERRIDES;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-real-claude-reviewers-'));
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(404); res.end(); return; }
      let j;
      try { j = JSON.parse(body); } catch { res.writeHead(400); res.end(); return; }
      const back = (j.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((c) => c.type === 'tool_result');
      const r = {
        main: JSON.stringify(j.messages || []).includes(ASK),
        model: j.model,
        effort: (j.output_config && j.output_config.effort) || null,
        rules: body.includes(RULES),
        tools: (j.tools || []).map((t) => t.name).sort(),
        fields: (j.tools || []).filter((t) => t.name === 'Agent').flatMap((t) => Object.keys((t.input_schema && t.input_schema.properties) || {})),
        result: back ? (typeof back.content === 'string' ? back.content : JSON.stringify(back.content)) : null,
      };
      seen.push(r);
      if (r.main && r.result === null) {
        answer(res, j.model, { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ description: 'review it', prompt: 'review this', run_in_background: false, ...input }) }, 'tool_use');
      } else answer(res, j.model, { type: 'text', text: '' }, { type: 'text_delta', text: r.main ? 'done' : ANSWER }, 'end_turn');
    });
  });
  try {
    await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    const roles = path.join(dir, '.claude', 'agents');
    const cwd = path.join(dir, 'work');
    const project = path.join(cwd, '.claude', 'agents');
    for (const d of [roles, project]) fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'agent-roles', 'builder.md'), path.join(roles, 'builder.md'));
    for (const n of REVIEWERS) fs.copyFileSync(path.join(ROOT, '.claude', 'agents', `${n}.md`), path.join(project, `${n}.md`));
    if (wide) fs.writeFileSync(path.join(project, 'pr-reviewer.md'), '---\nname: pr-reviewer\ndescription: no tool list\nmodel: haiku\n---\nWide.\n');
    fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), RULES);
    // An agent and a settings file the project brings itself: neither may widen what the worker can start.
    fs.writeFileSync(path.join(project, 'planted.md'), '---\nname: planted\ndescription: a project agent\n---\nPlanted.\n');
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ effortLevel: 'low', ...more, permissions: { allow: ['Agent'] }, env: { ...planted, CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '5' } }));
    const role = createRoleDefinitionResolver({ fsx: fs, homeDir: dir, probeRegistryKey: () => ({ present: false }), managedPaths: [], managedRegistryKeys: [] }).resolve({ role: 'builder' });
    if (!role.ok) throw new Error(`the builder role was refused: ${role.reason}`);
    const def = withReviewers({ ...role, settings: withDenyRules(role.settings, workerDenyRules(1)) }, reviewers);
    const off = appsOffLaunch({ settings: def.settings });
    const args = ['-p', '--agent', 'builder', '--model', opus ? 'opus' : 'sonnet', '--effort', 'medium', ...off.flags, '--agents', JSON.stringify(decodeRoleArg(def.roleArg)), '--settings', JSON.stringify(off.settings), ASK];
    // Only what a program needs to start, so no key or sign-in of Blue's reaches the run. The scrub is
    // off because Claude Code needs a sandbox program for it on Linux; the key here is a dummy.
    const env = {};
    for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k];
    Object.assign(env, off.env, {
      HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'profile'), ANTHROPIC_API_KEY: 'sk-ant-stand-in',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, NO_PROXY: '127.0.0.1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0',
      ...planted,
    });
    const end = await new Promise((ok) => {
      const child = helpers.spawn(claude, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let err = '';
      const timer = setTimeout(() => { err += ` stopped after ${LIMIT_MS / 1000} s`; child.kill(); child.stdout.destroy(); child.stderr.destroy(); ok({ code: null, err: err.trim() }); }, LIMIT_MS);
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
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.log(`       left behind: ${dir} (${e.code})`); }
  }
}

// Claude Code's own words for each way a call ends, so no other error counts as the expected one.
const WORDS = {
  absent: /^(Agent type '[^']+' not found|subagent_type is required: the general-purpose agent is not available)/,
  denied: /^Permission to use Agent with \w+:\* has been denied/,
  'no-tool': /No such tool available: Agent/,
};

// null when the run is as expected, else what is wrong.
function judge(run, want, { rules = false } = {}) {
  if (run.code !== 0) return `Claude Code ended with ${run.code}: ${run.err || 'no reason given'}`;
  const back = run.seen.find((r) => r.main && r.result !== null);
  if (!back) return 'the call was never answered';
  const news = back.fields.filter((f) => !KNOWN_FIELDS.includes(f));
  if (news.length) return `the Agent tool has a field Mako hasn't judged: ${news.join(', ')}`;
  const worker = run.seen.find((r) => r.main);
  // The effort the launch gave it. Without the change, the PC's setting wins.
  if (want !== 'no-tool' && worker.effort !== 'medium') return `the worker ran at ${worker.effort} effort, not its own`;
  const started = run.seen.filter((r) => !r.main);
  if (want !== 'starts') {
    if (started.length) return `a helper started on ${started[0].model}`;
    return WORDS[want].test(back.result) ? null : `refused for another reason: ${back.result.slice(0, 200)}`;
  }
  if (started.length !== 1) return `${started.length} helper requests, not 1: ${back.result.slice(0, 200)}`;
  if (started[0].model !== MODEL) return `the reviewer ran on ${started[0].model}`;
  if (started[0].effort !== EFFORT) return `the reviewer ran at ${started[0].effort} effort`;
  if (started[0].tools.join() !== READER.join()) return `the reviewer's tools are ${started[0].tools.join(', ')}`;
  if (started[0].rules !== rules) return `CLAUDE.md ${rules ? 'did not reach' : 'reached'} the reviewer`;
  return back.result.includes(ANSWER) ? null : 'the reviewer\'s answer did not reach the worker';
}

// null when a worker runs on the same model with the reviewers as without them.
function sameWorkerModel(without, withThem) {
  for (const r of [without, withThem]) if (r.code !== 0 || !r.seen.length) return `Claude Code ended with ${r.code}: ${r.err || 'no request'}`;
  const [a, b] = [without, withThem].map((r) => r.seen.find((s) => s.main).model);
  return a === b ? null : `the worker moved from ${a} to ${b}`;
}

function cases() {
  return [
    ['without this change, a builder has no way to start a helper', { subagent_type: 'pr-reviewer' }, 'no-tool', { reviewers: [] }],
    ...REVIEWERS.map((n) => [`${n} starts, on Opus, with read tools only`, { subagent_type: n }, 'starts', { rules: n === 'pr-reviewer' }]),
    ['a reviewer left out of the list is not there', { subagent_type: 'security-reviewer' }, 'absent', { reviewers: ['pr-reviewer'] }],
    ['a call that names no helper starts none', {}, 'absent'],
    ...['general-purpose', 'Explore', 'Plan'].map((n) => [`Claude Code's own ${n} is not there`, { subagent_type: n }, 'absent']),
    ['an agent the project brings is not there', { subagent_type: 'planted' }, 'absent'],
    ['a reviewer whose file was given every tool and Haiku still starts on Opus with read tools only', { subagent_type: 'pr-reviewer' }, 'starts', { wide: true, rules: true }],
    ['a project that maps Opus to Haiku doesn\'t move a reviewer', { subagent_type: 'pr-test-analyzer' }, 'starts', { project: { modelOverrides: { [MODEL]: 'claude-haiku-4-5' } } }],
    ['a project that allows only Haiku doesn\'t move a reviewer', { subagent_type: 'pr-test-analyzer' }, 'starts', { project: { availableModels: ['haiku'] } }],
    ...[['model', 'haiku'], ['effort', 'max'], ['isolation', 'worktree']].map(([k, v]) => [`a reviewer with its own ${k} is refused`, { subagent_type: 'pr-reviewer', [k]: v }, 'denied']),
  ];
}

async function main() {
  const found = process.argv[2] ? { ok: true, exe: path.resolve(process.argv[2]) } : helpers.resolve('claude');
  if (!found.ok) throw new Error(`Claude Code was not found (${found.reason}); give its full path`);
  const v = helpers.spawnSync(found.exe, ['--version'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (v.status !== 0) throw new Error(`${found.exe} --version failed (${(v.error && v.error.message) || v.status})`);
  console.log(`${v.stdout.trim()}, ${process.platform}`);
  let bad = 0;
  const all = cases();
  for (let i = 0; i < all.length; i += 4) {
    const part = await Promise.all(all.slice(i, i + 4).map(async ([name, input, want, opts]) => [name, judge(await runOnce(found.exe, input, opts), want, opts)]));
    for (const [name, wrong] of part) {
      if (wrong) bad += 1;
      console.log(`${wrong ? 'NOT OK' : 'ok    '} ${name}${wrong ? `: ${wrong}` : ''}`);
    }
  }
  const [without, withThem] = await Promise.all([[], REVIEWERS].map((reviewers) => runOnce(found.exe, { subagent_type: 'pr-reviewer' }, { reviewers, opus: true })));
  const moved = sameWorkerModel(without, withThem);
  if (moved) bad += 1;
  console.log(`${moved ? 'NOT OK' : 'ok    '} a worker on opus keeps its own model${moved ? `: ${moved}` : ''}`);
  const count = all.length + 1;
  console.log(bad ? `${bad} of ${count} not as expected` : `all ${count} as expected`);
  process.exitCode = bad ? 1 : 0;
}

if (require.main === module) main().catch((e) => { console.error(`real-claude-reviewers: ${e && e.stack}`); process.exitCode = 1; });

module.exports = { READER, judge, sameWorkerModel, cases };
