'use strict';
// Run: node app/e2e/real-claude-leftovers.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74 (b): what a REAL Claude Code leaves running when Blue closes its pane, or Mako. A dev server that
// lives on keeps its port and holds the agent's folder, unseen. PR #1243 checks this with a
// stand-in agent; here Claude Code itself starts two servers (stubs/leftover-server.js):
//   background  with its shell tool's own "run in the background";
//   cutloose    with an ordinary command that puts the server in the background and ends at once ("&" in
//               Bash, Start-Process in PowerShell). Nothing links it to the pane any more: issue #1244.
// Each run is a fresh Mako with one Claude pane:
//   pane        the pane is closed with its ✕;
//   quit        Mako is closed through app.quit(), as the menu's Exit does it;
//   planted     the pane's ✕ again, but Mako can't find taskkill (Windows only).
// The background server must be gone after the first two. The cut-loose one is only reported.
// A server is "running" while it answers on its own port with its own process ID.
//
// The service is a stand-in on this machine (startService below): Claude Code is given its address and a
// made-up login, so nothing is signed in, paid for or sent to Anthropic. It listens on 127.0.0.1 only,
// answers only requests that carry this run's made-up login, and ends with it.
//
// Windows only: elsewhere Mako doesn't end a pane's programs by their tree (process-tree.js). There the
// same steps run and say what is left, and the run then FAILS, saying why.
// Not covered: a server started by an MCP server or a subagent, Mako killed or crashed, Windows shutting
// down, and the Claude Code version on Blue's PCs, which updates itself.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ALLOWED_TOOLS } = require('../authority-level.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-claude');
const STEP_MS = 30000;
const GONE_MS = 20000;
const KINDS = Object.freeze(['background', 'cutloose']);
const SERVER = 'mako-e2e-server.js';
const PROMPTS = Object.freeze({ background: 'mako-e2e start the server in the background', cutloose: 'mako-e2e start the server and let go of it' });
const DONE = Object.freeze({ background: 'Heron started, made up.', cutloose: 'Otter started, made up.' });
// The shell tool's input for each server, for whichever shell tool Claude Code offers.
const INPUTS = Object.freeze({
  Bash: Object.freeze({
    background: { command: `node ${SERVER} background`, run_in_background: true },
    cutloose: { command: `node ${SERVER} cutloose > /dev/null 2>&1 &` },
  }),
  PowerShell: Object.freeze({
    background: { command: `node ${SERVER} background`, run_in_background: true },
    cutloose: { command: `Start-Process node -ArgumentList '${SERVER}','cutloose' -WindowStyle Hidden` },
  }),
});

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in service ----

/** Which answer a request gets. Pure, so app/e2e-real-claude-leftovers.test.js checks it. */
function answerFor(body) {
  const names = (Array.isArray(body && body.tools) ? body.tools : []).map((t) => t && t.name);
  // Claude Code also asks for a title for the session, with no tools.
  if (!names.length) return { name: 'no tools', text: 'Made-up title' };
  const users = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
  // The newest prompt of this run, and whether its command's result has come back since.
  let kind = null;
  let result = false;
  for (const said of users) {
    const k = KINDS.find((x) => said.includes(PROMPTS[x]));
    if (k) { kind = k; result = false; }
    if (said.includes('tool_result')) result = true;
  }
  if (!kind) return { name: 'none of this run\'s prompts', text: 'Not expected, made up.' };
  if (result) return { name: `${kind} done`, text: DONE[kind] };
  const tool = ['Bash', 'PowerShell'].find((n) => names.includes(n));
  return tool ? { name: kind, tool, input: { ...INPUTS[tool][kind], description: 'A made-up server' } } : { name: 'no shell tool was offered', text: 'No shell tool was offered.' };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const id = () => crypto.randomBytes(8).toString('hex');
  const block = answer.tool
    ? [{ type: 'tool_use', id: `toolu_${id()}`, name: answer.tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: `msg_${id()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block[0] },
    { type: 'content_block_delta', index: 0, delta: block[1] },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: answer.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

async function startService() {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const answers = [];  // the name of each answer given, in order
  const tools = new Set(); // the shell tool each command went through
  const problems = []; // requests refused, and the stand-in's own errors
  const other = [];    // other addresses asked for, printed with each run: a newer version may ask more
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy()); // Claude Code letting go mid-request, as it does when its pane closes
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, type, message) => json(status, { type: 'error', error: { type, message } });
      if (req.headers.authorization !== `Bearer ${login}`) { problems.push('refused: not this run\'s login'); fail(401, 'authentication_error', 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method === 'POST' && url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      if (req.method !== 'POST' || url !== '/v1/messages') { other.push(`${req.method} ${url}`); fail(404, 'not_found_error', 'the stand-in has only /v1/messages'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { problems.push('refused: not JSON'); fail(400, 'invalid_request_error', 'not JSON'); return; }
      const answer = answerFor(body);
      answers.push(answer.name);
      if (answer.tool) tools.add(answer.tool);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(answer, body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => problems.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    login, answers, tools, problems, other, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/**
 * The environment Mako is started with, and so its panes. Every Claude or Anthropic name this machine
 * has is left out first (a builder's own login must never reach the pane, nor a real service), and so
 * is every name that says it holds a key: the pane runs commands.
 */
function claudeEnv(base, service, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$|^AWS_|TOKEN|SECRET|PASSW|CREDENTIAL|KEY$|_PAT$|^SSH_|_URL$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, {
    PATH: [programDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter),
    ANTHROPIC_BASE_URL: service.url,
    ANTHROPIC_AUTH_TOKEN: service.login,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_RETRIES: '0',
    DISABLE_AUTOUPDATER: '1',
  });
}

/** Claude Code's first-run questions, answered: they would otherwise take the prompt. */
function firstRunAnswers(folders) {
  const projects = {};
  for (const f of folders) {
    let real = f;
    try { real = fs.realpathSync.native(f); } catch { /* the plain spelling is still there */ }
    for (const p of [f, real]) for (const s of [p, p.replace(/\\/g, '/')]) projects[s] = { hasTrustDialogAccepted: true };
  }
  return { hasCompletedOnboarding: true, theme: 'dark', projects };
}

// ---- the servers ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits until test() is true; false if it never is. */
async function until(test, ms) {
  const end = Date.now() + (ms || STEP_MS);
  while (!await test()) { if (Date.now() > end) return false; await sleep(200); }
  return true;
}

/** What a started server wrote about itself, or null when it hasn't. */
function serverOf(folder, kind) {
  const file = path.join(folder, `${kind}.server.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/**
 * This very server, now: 'itself' (it answers with its own process ID), 'gone' (its port is closed, or
 * another program has it), or 'unclear' (no answer in time, or a broken one), which never counts as gone.
 */
function look(server) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: server.port, timeout: 3000, agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('error', () => resolve('unclear'));
      res.on('end', () => resolve(text === JSON.stringify({ kind: server.kind, pid: server.pid }) ? 'itself' : 'gone'));
    });
    req.on('timeout', () => { resolve('unclear'); req.destroy(); });
    req.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? 'gone' : 'unclear'));
  });
}

// ---- the runs ----

function scenario(S, how) {
  return {
    id: `real-claude-leftovers-${how}`, steps: [], rows: ['S74'],
    title: { pane: 'servers a real Claude Code started, after its pane\'s ✕', quit: 'the same, after Mako\'s Exit', planted: 'the pane\'s ✕ again, but Mako can\'t end the pane\'s programs' }[how],
    async run(ctx) {
      const program = claudeProgram();
      const service = await startService();
      const before = { ...process.env };
      const servers = [];
      try {
        // The harness starts Mako with this process's own environment.
        const env = claudeEnv(before, service, path.dirname(program));
        for (const k of Object.keys(process.env)) delete process.env[k];
        Object.assign(process.env, env);
        await drive(ctx, service, program, how, S, servers);
      } finally {
        for (const k of Object.keys(process.env)) delete process.env[k];
        Object.assign(process.env, before);
        await service.stop();
        // What lived on is ended here, also after a failed step: only a server that answers as itself. One that
        // doesn't ends by its own time limit.
        for (const s of servers) if (await look(s) === 'itself') try { process.kill(s.pid); } catch (e) { ctx.check(`the ${s.kind} server was ended after the run`, e.code === 'ESRCH', e.code); }
      }
    },
  };
}

async function drive(ctx, service, program, how, S, servers) {
  if (!ctx.isWindows) {
    // A Claude pane starts through powershell.exe (app/main.js, pty-start); a stand-in of that name
    // starts the real Claude Code itself, without Mako's subprocess scrub, which on Linux needs a
    // program (bubblewrap) this machine may not have. On Windows the pane starts exactly as Blue's does.
    fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'), `#!/bin/sh\nunset CLAUDE_CODE_SUBPROCESS_ENV_SCRUB\nexec "${program}" --allowedTools '${ALLOWED_TOOLS.medium.join(',')}' --permission-mode default\n`, { mode: 0o755 });
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' });
  const work = ctx.agentWorktree(main, 'real-task');
  fs.copyFileSync(path.join(__dirname, 'stubs', 'leftover-server.js'), path.join(work, SERVER));
  ctx.writeJson(path.join(ctx.paths.home, '.claude.json'), firstRunAnswers([main, work]));
  const m = await ctx.launch();
  // The checks read the pane's words from the page: with no WebGL, xterm draws them as text.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  // GitHub's Windows screen is small; zoomed out, a whole permission question fits in the pane.
  await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setZoomFactor(0.5)));
  if (how === 'planted') await m.app.evaluate(() => {
    const h = process.mainModule.require('./helper-programs');
    const real = h.path;
    h.path = (name) => { if (name === 'taskkill') throw Object.assign(new Error('taskkill-not-found'), { code: 'taskkill-not-found' }); return real(name); };
  });
  const screen = () => m.page.evaluate(() => { const r = document.querySelector('.xterm-rows'); return r ? r.textContent.replace(/\s+/g, ' ').slice(-250) : 'no terminal'; })
    .catch((e) => `the screen can't be read: ${oneLine(e)}`);
  // Any of these words, as they are.
  const shows = (...words) => m.waitFor((list) => { const r = document.querySelector('.xterm-rows'); const text = r ? r.textContent.replace(/\s+/g, ' ') : ''; return list.some((w) => text.includes(w)); }, words, `"${words.join('" or "')}" in the pane`, STEP_MS)
    .then(() => true, (e) => { process.stdout.write(`    (not seen: ${oneLine(e)})\n`); return false; });
  const step = async (label, ok) => {
    const seen = ok ? undefined : `answers: ${service.answers.join(', ') || 'none'} | ${service.problems.join(', ') || 'no problems'} | ${await screen()}`;
    if (ctx.check(label, ok, seen)) return;
    if (ctx.opts.artifactsDir) try {
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-failed.png`), timeout: 10000 });
    } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
    throw new Error(`stopped at: ${label}`);
  };

  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  await m.page.click('.tab[data-tab="terminals"]');
  // Its input box's last line, whichever of its forms this version draws.
  await step('a real Claude Code started in the pane and is waiting for a prompt', await shows('? for shortcuts', 'shift+tab to cycle', 'mode on'));
  for (const kind of KINDS) {
    await m.page.click('.xterm-screen');
    await m.page.keyboard.type(PROMPTS[kind]);
    await sleep(500);
    await m.page.keyboard.press('Enter');
    await step(`${kind}: Claude Code asks for permission to start the server`, await shows('Do you want to proceed?'));
    await sleep(2000); // Claude Code takes no answer in the first moment a question is up
    await m.page.keyboard.press('1');
    await step(`${kind}: allowed in the pane, the server starts`, await until(() => serverOf(work, kind)));
    servers.push(serverOf(work, kind));
    await step(`${kind}: and Claude Code goes on`, await shows(DONE[kind]));
  }
  await sleep(3000); // the shell that let go of its server has ended by now
  const alive = [];
  for (const s of servers) alive.push(await look(s));
  await step('both servers answer just before the end', alive.join() === 'itself,itself');
  process.stdout.write(`    started through: ${[...service.tools].join(', ')}\n`);

  if (how === 'quit') await m.close();
  else {
    await m.page.locator('.term-pane .x').first().click();
    await step('the pane closes', await m.waitFor(() => !document.querySelector('.term-pane'), null, 'no pane', STEP_MS).then(() => true, (e) => { process.stdout.write(`    (${oneLine(e)})\n`); return false; }));
  }
  const at = Date.now();
  await until(async () => await look(servers[0]) === 'gone', GONE_MS);
  // The other one gets as long as the first needed, and 5 seconds more.
  await until(async () => await look(servers[1]) === 'gone', 5000);
  S.left = {};
  for (const s of servers) S.left[s.kind] = await look(s) !== 'gone';
  process.stdout.write(`    ${Math.round((Date.now() - at) / 1000)} s after the end, still running: ${servers.filter((s) => S.left[s.kind]).map((s) => `${s.kind} (${s.pid}, started by ${s.startedBy})`).join(', ') || 'none'}\n`);
  if (how !== 'quit') await m.close();
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  for (const l of m.mainOut.split(/\r?\n/).filter((x) => x.includes('[process-tree]'))) process.stdout.write(`    ${l.slice(0, 200)}\n`);
  process.stdout.write(`    the stand-in was also asked for: ${[...new Set(service.other)].join(', ') || 'nothing else'}\n`);
  ctx.check('the stand-in refused no login and no body', service.problems.length === 0, service.problems.join(', '));
}

/**
 * What is wrong with what each run left, on Windows. left: { pane, quit, planted }, each { background, cutloose }.
 * cutloose is not judged: issue #1244's fix makes it `false` for pane and quit here. Pure.
 */
function judge(left) {
  const want = {
    pane: [false, 'after the pane\'s ✕ the background server still runs'],
    quit: [false, 'after Mako\'s Exit the background server still runs'],
    planted: [true, 'planted: with no taskkill the background server should live on, and the check didn\'t see it'],
  };
  const bad = [];
  for (const [how, [right, words]] of Object.entries(want)) {
    const got = left[how] && left[how].background;
    if (typeof got !== 'boolean') bad.push(`${how}: nothing was measured, the run stopped earlier`);
    else if (got !== right) bad.push(words);
  }
  return bad;
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-claude-leftovers: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const isWindows = process.platform === 'win32';
  const left = {};
  const failures = [];
  for (const how of isWindows ? ['pane', 'quit', 'planted'] : ['pane', 'quit']) {
    const S = {};
    const r = await runScenario(scenario(S, how), opts);
    failures.push(...verdict([r], { ci: process.env.GITHUB_ACTIONS === 'true' }).failures);
    left[how] = S.left;
  }
  if (isWindows) failures.push(...judge(left));
  else failures.push(`not judged: this is ${process.platform}, where Mako doesn't end a pane's programs by their tree`);
  process.stdout.write(`\nlet go of by their shell and not judged (issue #1244): ${JSON.stringify(left)}\n`);
  process.stdout.write(`\nreal Claude Code leftovers: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-claude-leftovers crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { answerFor, streamEvents, startService, claudeEnv, firstRunAnswers, look, serverOf, judge, PROMPTS, DONE, INPUTS, KINDS, INSTALL };
