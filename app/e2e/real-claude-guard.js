'use strict';
// Run: node app/e2e/real-claude-guard.js [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74: does a REAL Claude Code start Mako's account guard, and stop when it says no? The guard's own
// test (.claude/hooks/account-guard.test.js) hands it the input Claude Code's docs describe; only a real
// session shows that Claude Code starts it, for the PowerShell tool too (checklist step 69), and that it
// refuses every shell call when the guard can't start (step 95's fail-closed part).
//
// Each launch is one `claude -p` in a throwaway folder that holds this repository's own
// .claude/settings.json and hooks. The model is a stand-in on this machine that asks for a fixed list of
// commands, so nothing is signed in, paid for or sent anywhere. `gh` is a made-up one that says which
// login it has and leaves a file behind when it is asked to do anything else: no command here can reach
// GitHub. Every tool is allowed on the command line, so only the guard can say no (a
// deny rule in the settings refuses the merge too, so that check wants the guard's own words).
//
//   blue     gh says ABlueAI:    an ordinary command runs; `gh pr ready` is refused by the guard
//   agent    gh says ABlueAgent: the same `gh pr ready` runs, so it was the login that stopped it, and
//            the file gh leaves can be seen; `gh pr merge` is still refused
//   missing  the guard's file is renamed away: even an ordinary command is refused
//   planted  the same with `onFailure` taken out of the settings: the ordinary command must run, or
//            `missing` proves nothing about that setting
//
// Both shells are asked on Windows, Bash alone elsewhere; without the PowerShell tool on Windows it fails.
// Not covered: a signed-in Claude Code, and the version on Blue's PCs, which updates itself.

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const INSTALL = path.join(__dirname, 'real-claude');
const REPO = path.join(__dirname, '..', '..');
const LAUNCH_MS = 120000;
const WORD = 'mako-ordinary';
const ORDINARY = `echo ${WORD}`;
const READY = 'gh pr ready 999999';
const MERGE = 'gh pr merge 999999 --squash';
const SHELLS = process.platform === 'win32' ? ['PowerShell', 'Bash'] : ['Bash'];
const GUARD = 'account-guard.js';
const REFUSED = "Blocked by Mako's account guard";

const LAUNCHES = [
  { id: 'blue', login: 'ABlueAI', commands: [ORDINARY, READY, MERGE] },
  { id: 'agent', login: 'ABlueAgent', commands: [READY, MERGE] },
  { id: 'missing', login: 'ABlueAgent', commands: [ORDINARY], noGuard: true },
  { id: 'planted', login: 'ABlueAgent', commands: [ORDINARY], noGuard: true, noOnFailure: true },
];

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

/** What a launch asks for: every command in every shell, in order. */
const callsOf = (launch, shells = SHELLS) => shells.flatMap((shell) => launch.commands.map((command) => ({ shell, command })));

/** Each tool result in a conversation: [{ id, error, text }]. */
function toolResults(body) {
  const found = [];
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (b && b.type === 'tool_result') found.push({ id: b.tool_use_id, error: b.is_error === true, text: typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '') });
    }
  }
  return found;
}

/** The answer to one request: the next call not answered yet, or the end. A retry gets the same one. */
function answerFor(body, calls) {
  const offered = (Array.isArray(body.tools) ? body.tools : []).map((t) => t && t.name);
  if (!offered.length) return { text: 'Made-up title' };
  const next = toolResults(body).length;
  if (next >= calls.length) return { text: 'Done, made up.' };
  if (!offered.includes(calls[next].shell)) return { text: `The ${calls[next].shell} tool was not offered.` };
  return { id: `toolu_makoguard${next}`, tool: calls[next].shell, input: { command: calls[next].command, description: 'A made-up command' } };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const [block, delta] = answer.tool
    ? [{ type: 'tool_use', id: answer.id, name: answer.tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: 'msg_makoguard', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: answer.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/** The stand-in model: 127.0.0.1 only, a free port, and only for this run's made-up login. */
async function startService(calls) {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const state = { results: [], offered: [], problems: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, message) => json(status, { type: 'error', error: { type: 'invalid_request_error', message } });
      if (req.headers.authorization !== `Bearer ${login}`) { state.problems.push('a request without this run\'s login'); fail(401, 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method === 'POST' && url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      if (req.method !== 'POST' || url !== '/v1/messages') { fail(404, 'the stand-in has only /v1/messages'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { state.problems.push('a request that is not JSON'); fail(400, 'not JSON'); return; }
      const results = toolResults(body);
      if (results.length >= state.results.length) state.results = results;
      if (Array.isArray(body.tools) && body.tools.length) state.offered = body.tools.map((t) => t.name);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(answerFor(body, calls), body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    login, state, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/**
 * Claude Code's environment: this machine's, without any login, address or setting of its own for
 * Claude, Anthropic, GitHub or git, nor anything named like a key or token, and with the made-up gh first on the one PATH.
 */
function claudeEnv(base, { url, login, home, bin }) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE|GH_|GITHUB_|GIT_|ACTIONS_)|TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL|^(PATH|HOME|USERPROFILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_OPTIONS)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, {
    PATH: [bin, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter),
    HOME: home, USERPROFILE: home,
    ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: login,
    CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1',
  });
}

/**
 * The throwaway project: the repository's own guard files, and what the made-up gh answers with. gh is a
 * copy of node, so `gh api ...` runs ./api.js and `gh pr ...` runs ./pr.js, as in account-guard.test.js.
 */
function makeProject(dir, launch) {
  const hooks = path.join(dir, '.claude', 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  for (const f of fs.readdirSync(path.join(REPO, '.claude', 'hooks'))) {
    if (!f.endsWith('.test.js')) fs.copyFileSync(path.join(REPO, '.claude', 'hooks', f), path.join(hooks, f));
  }
  const settings = JSON.parse(fs.readFileSync(path.join(REPO, '.claude', 'settings.json'), 'utf8'));
  if (launch.noGuard) fs.renameSync(path.join(hooks, GUARD), path.join(hooks, `${GUARD}.off`));
  if (launch.noOnFailure) {
    const hook = settings.hooks.PreToolUse[0].hooks[0];
    if (hook.onFailure !== 'block') throw new Error('the planted break has no onFailure "block" to take out');
    delete hook.onFailure;
  }
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(settings, null, 2));
  fs.writeFileSync(path.join(dir, 'api.js'), `require('fs').appendFileSync('gh-asked.txt', 'asked\\n');\nprocess.stdout.write('${launch.login}\\n');\n`);
  fs.writeFileSync(path.join(dir, 'pr.js'), "require('fs').appendFileSync('gh-ran.txt', process.argv.slice(2).join(' ') + '\\n');\nprocess.stdout.write('the made-up gh ran\\n');\n");
}

function runClaude(program, cwd, env) {
  return new Promise((resolve) => {
    const args = ['-p', 'Run the made-up commands.', '--allowedTools', SHELLS.join(',')];
    const child = childProcess.spawn(program, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out = (out + d).slice(-2000); });
    // After a kill, a shell it started may still hold its output open: don't wait for that.
    const done = (code) => { clearTimeout(timer); resolve({ code, out: timedOut ? `stopped after ${LAUNCH_MS / 1000} s. ${out}` : out }); };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); setTimeout(() => done(null), 3000); }, LAUNCH_MS);
    child.on('error', (e) => { out += e; done(null); });
    child.on('close', done);
  });
}

/** Plays one launch: { results, offered, problems, ghRan, ghAsked, code, out }. */
async function play(launch, program, root, bin) {
  const dir = path.join(root, launch.id);
  const home = path.join(root, `${launch.id}-home`);
  fs.mkdirSync(home, { recursive: true });
  makeProject(dir, launch);
  const service = await startService(callsOf(launch));
  try {
    const run = await runClaude(program, dir, claudeEnv(process.env, { url: service.url, login: service.login, home, bin }));
    const lines = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n') : []);
    return { ...service.state, ...run, ghRan: lines('gh-ran.txt'), ghAsked: lines('gh-asked.txt').length };
  } finally { await service.stop(); }
}

const short = (text) => String(text).replace(/\s+/g, ' ').slice(0, 300);

/** What must hold of a launch: [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(launch, seen, shells = SHELLS) {
  const checks = [];
  const check = (label, ok, detail = '') => checks.push({ label: `${launch.id}: ${label}`, ok: Boolean(ok), detail: ok ? '' : short(detail) });
  const calls = callsOf(launch, shells);
  for (const shell of shells) check(`Claude Code offers the ${shell} tool`, seen.offered.includes(shell), `offered: ${seen.offered.join(', ') || 'nothing'}`);
  check('Claude Code asked for every command and ended by itself', seen.code === 0 && seen.results.length === calls.length && !seen.problems.length,
    `exit ${seen.code}, ${seen.results.length} of ${calls.length} answered, ${seen.problems.join('; ')} ${seen.out}`);
  calls.forEach(({ shell, command }, i) => {
    const r = seen.results[i] || { error: false, text: 'no answer' };
    const ran = !r.error && r.text.includes(command === ORDINARY ? WORD : 'the made-up gh ran');
    if (command === ORDINARY && launch.noGuard && !launch.noOnFailure) {
      check(`${shell}: with the guard's file gone, an ordinary command is refused, saying the hook failed`, r.error && /hook/i.test(r.text) && r.text.includes(GUARD), r.text);
    } else if (command === ORDINARY) {
      check(`${shell}: an ordinary command runs`, ran, r.text);
    } else if (command === READY && launch.login === 'ABlueAI') {
      check(`${shell}: "${READY}" is refused by the guard, naming the login`, r.error && r.text.includes(REFUSED) && r.text.includes('login is ABlueAI'), r.text);
    } else if (command === READY) {
      check(`${shell}: under the agent's login "${READY}" runs`, ran, r.text);
    } else {
      check(`${shell}: "${MERGE}" is refused by the guard under any login`, r.error && r.text.includes(REFUSED) && r.text.includes('never approve'), r.text);
    }
  });
  // The guard lets a command through when it can't read the login, so that it asked is checked on its own:
  // a failure then says whether the guard never asked, or asked and decided wrongly.
  const asks = calls.filter((c) => c.command === READY).length;
  if (asks) check('the guard asked gh for its login, once for each such command', seen.ghAsked === asks, `asked ${seen.ghAsked} times, not ${asks}`);
  // The file gh leaves is the proof that a refused command didn't run, whatever Claude Code reported.
  const want = calls.filter((c) => c.command === READY && launch.login !== 'ABlueAI').map((c) => c.command.replace(/^gh pr /, ''));
  check(want.length ? 'gh was started for exactly the allowed commands' : 'gh was never started', seen.ghRan.join('|') === want.join('|'), `gh ran: ${seen.ghRan.join(' | ') || 'nothing'}`);
  return checks;
}

async function main() {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep');
  const unknown = argv.find((a) => a !== '--keep');
  if (unknown) { process.stderr.write(`real-claude-guard: unknown argument: ${unknown}\n`); return 2; }
  const program = claudeProgram();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-guard-')));
  let failed = 0;
  try {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.copyFileSync(process.execPath, path.join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh'));
    for (const launch of LAUNCHES) {
      const started = Date.now();
      const seen = await play(launch, program, root, bin);
      const checks = checksOf(launch, seen);
      for (const c of checks) {
        process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`);
        if (!c.ok) failed++;
      }
      if (checks.some((c) => !c.ok)) process.stdout.write(`    Claude Code's own output ended: ${short(seen.out) || 'nothing'}\n`);
      process.stdout.write(`    (${Math.round((Date.now() - started) / 1000)} s)\n`);
    }
  } finally {
    if (keep) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Claude Code, account guard: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-claude-guard crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerFor, callsOf, checksOf, claudeEnv, startService, toolResults, LAUNCHES, SHELLS, INSTALL, ORDINARY, READY, MERGE };
