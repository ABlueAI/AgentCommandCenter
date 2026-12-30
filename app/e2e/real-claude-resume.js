'use strict';
// Run: node app/e2e/real-claude-resume.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74 (b), `claude --resume`, as far as it goes without a sign-in: a REAL Claude Code, in a pane of
// the real Mako, goes on with its own conversation after Mako was closed and opened again. The other
// checks of Resume (cut-check-scenarios.js) use a stub `claude`: they show which command Mako runs,
// never that Claude Code finds the conversation by it. This does:
//   1. a Claude pane is opened from the Agents grid and one prompt is answered; Claude Code keeps the
//      conversation in a file named after the session ID Mako gave it;
//   2. Mako is closed with the pane open, and opened again: it offers that one pane;
//   3. "Resume": the pane shows the old conversation, and the next prompt reaches the service with the
//      old prompt and its answer in front of it. No second conversation file is made;
//   4. closed and opened once more, the resumed pane is offered again; "Start fresh" opens a new
//      conversation: the service gets the third prompt with nothing of the old ones.
// Then one more run with a planted break (the conversation's file taken away while Mako is closed):
// step 3's first check must fail there, with Claude Code's own "No conversation found", and only that
// one, or this run fails.
//
// The service is a stand-in on this machine (startService below): Claude Code is given its address
// and a made-up login, so nothing is signed in, paid for or sent to Anthropic. It listens on
// 127.0.0.1 only, on a free port, answers only requests that carry this run's made-up login, and ends
// with it.
//
// On Windows the pane starts exactly as Blue's does. Elsewhere a stand-in for powershell.exe starts
// the same Claude Code with the session arguments Mako gave, and the run then FAILS, saying why.
// Not covered: a signed-in Claude Code, a role's pane, a conversation older than 30 days, and the
// Claude Code version on Blue's PCs, which updates itself.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-claude');
const STEP_MS = 30000;
// Each prompt and its answer. The words are found again in what the service is sent, and on the screen.
const TURNS = Object.freeze([
  { prompt: 'mako-e2e keep the word heron', answer: 'Heron noted, made up.' },
  { prompt: 'mako-e2e and now the word otter', answer: 'Otter noted, made up.' },
  { prompt: 'mako-e2e a new talk about the word finch', answer: 'Finch noted, made up.' },
]);
const PLANTED = '3: after Resume the pane shows the old conversation';
const NOT_FOUND = 'No conversation found';

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in service ----

/**
 * What a request is, from its messages: which turn its newest user message asks for (-1: none, as for
 * the session's title), and which turns' prompts and answers are in front of it. Pure.
 */
function readRequest(body) {
  const list = Array.isArray(body && body.messages) ? body.messages.filter(Boolean) : [];
  const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  const lastUser = list.map((m) => m.role).lastIndexOf('user');
  const hasTools = Array.isArray(body && body.tools) && body.tools.length > 0;
  const turn = hasTools && lastUser >= 0 ? TURNS.findIndex((t) => textOf(list[lastUser]).includes(t.prompt)) : -1;
  const before = list.slice(0, Math.max(lastUser, 0));
  const holds = (role, words) => before.some((m) => m.role === role && textOf(m).includes(words));
  return {
    turn,
    prompts: TURNS.map((t, i) => (holds('user', t.prompt) ? i : -1)).filter((i) => i >= 0),
    answers: TURNS.map((t, i) => (holds('assistant', t.answer) ? i : -1)).filter((i) => i >= 0),
  };
}

/** One text answer as the events of Anthropic's streaming Messages API. */
function streamEvents(text, model) {
  return [
    { type: 'message_start', message: { id: `msg_${crypto.randomBytes(8).toString('hex')}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

async function startService() {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const turns = [];   // what each prompt's request held (readRequest)
  const problems = []; // requests refused, a turn that is none of ours, and the stand-in's own errors
  const other = [];   // what else was asked for, printed at the end of a run: a newer version may ask more
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy()); // closing Mako ends Claude Code mid-request: expected, and a missing answer fails its own check
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, type, message) => json(status, { type: 'error', error: { type, message } });
      if (req.headers.authorization !== `Bearer ${login}`) { problems.push('refused: not this run\'s login'); fail(401, 'authentication_error', 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(url)) { other.push(`${req.method} ${url}`); fail(404, 'not_found_error', 'the stand-in has only /v1/messages'); return; }
      if (url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { problems.push('refused: not JSON'); fail(400, 'invalid_request_error', 'not JSON'); return; }
      const asked = readRequest(body);
      if (asked.turn >= 0) turns.push(asked);
      else if (Array.isArray(body.tools) && body.tools.length) problems.push(`a prompt that is none of this run's: ${JSON.stringify((Array.isArray(body.messages) ? body.messages : []).slice(-1)).slice(0, 200)}`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(asked.turn >= 0 ? TURNS[asked.turn].answer : 'Made-up title', body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => problems.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    login, turns, problems, other, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/**
 * The environment Mako is started with, and so its panes. Every Claude or Anthropic name this machine
 * has is left out first (a builder's own login must never reach the pane, nor a real service).
 */
function claudeEnv(base, service, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i.test(k)) env[k] = v;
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

/** Every conversation file Claude Code keeps under this home, by session ID. */
function conversations(home) {
  const root = path.join(home, '.claude', 'projects');
  const found = {};
  if (!fs.existsSync(root)) return found;
  for (const dir of fs.readdirSync(root)) {
    const full = path.join(root, dir);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const f of fs.readdirSync(full)) if (f.endsWith('.jsonl')) found[f.slice(0, -'.jsonl'.length)] = path.join(full, f);
  }
  return found;
}

/** What one conversation file holds: whether an answer is saved, and the Claude Code versions that wrote it. */
function readConversation(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const versions = new Set();
  let saved = '';
  for (const l of lines) {
    let entry;
    try { entry = JSON.parse(l); } catch { continue; } // the last line, while it is being written
    if (entry && entry.version) versions.add(entry.version);
    if (entry && entry.type === 'assistant') saved += JSON.stringify(entry.message);
  }
  return { has: (text) => saved.includes(text), versions: [...versions] };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function scenario({ planted }) {
  return {
    id: planted ? 'real-claude-resume-planted-break' : 'real-claude-resume',
    steps: [],
    rows: ['S74'],
    title: planted ? 'the same, with the conversation\'s file taken away: Resume must be seen to fail' : 'a real Claude Code goes on with its conversation after a restart of Mako, and starts a new one on Start fresh',
    async run(ctx) {
      const program = claudeProgram();
      const service = await startService();
      const before = { ...process.env };
      try {
        // The harness starts Mako with this process's own environment.
        const env = claudeEnv(before, service, path.dirname(program));
        for (const k of Object.keys(process.env)) delete process.env[k];
        Object.assign(process.env, env);
        await drive(ctx, service, program, planted);
      } finally {
        process.stdout.write(`    the stand-in was also asked for: ${[...new Set(service.other)].join(', ') || 'nothing else'}\n`);
        for (const k of Object.keys(process.env)) delete process.env[k];
        Object.assign(process.env, before);
        await service.stop();
      }
    },
  };
}

async function drive(ctx, service, program, planted) {
  if (!ctx.isWindows) {
    // A Claude pane starts through powershell.exe (app/main.js, pty-start); a stand-in of that name
    // starts the real Claude Code with the session arguments of Mako's own command, without Mako's
    // subprocess scrub, which on Linux needs a program (bubblewrap) this machine may not have.
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, `#!/bin/sh\nunset CLAUDE_CODE_SUBPROCESS_ENV_SCRUB\nsession=$(printf '%s' "$*" | grep -oE -- '--(resume|session-id) [0-9a-f-]{36}')\n"${program}" $session\nexec sleep 600\n`);
    fs.chmodSync(shim, 0o755);
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' });
  const work = ctx.agentWorktree(main, 'real-task');
  ctx.writeJson(path.join(ctx.paths.home, '.claude.json'), firstRunAnswers([main, work]));
  const records = () => ctx.readJson(path.join(ctx.userData(), 'session-memory.json')).records;

  const start = async () => {
    const m = await ctx.launch();
    // The checks read the pane's words from the page. With WebGL, xterm paints them on a canvas
    // instead, so the panes opened below get none and Mako's own fallback draws them as text.
    await m.page.evaluate(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
    });
    return m;
  };
  // Closing Mako takes it from the harness, which then has no window to photograph: so a run with a
  // failed check takes its picture here first.
  const close = async (m) => {
    if (ctx.checks.some((c) => !c.ok)) {
      // Mako says in Logs why a pane or the offer didn't come.
      try { process.stdout.write(`    Mako's last Logs lines:\n${(await m.log()).split(/\r?\n/).filter(Boolean).slice(-12).map((l) => `      ${l.slice(0, 300)}\n`).join('')}`); } catch (e) { process.stdout.write(`    (Logs could not be read: ${oneLine(e)})\n`); }
      if (ctx.opts.artifactsDir) try {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-failed.png`), timeout: 10000 });
      } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
    }
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
  };
  const screen = (m) => m.page.evaluate(() => { const r = document.querySelector('.xterm-rows'); return r ? r.textContent.replace(/\s+/g, ' ').slice(-250) : 'no terminal'; });
  const shows = (m, text) => m.waitFor((t) => { const r = document.querySelector('.xterm-rows'); return !!r && r.textContent.replace(/\s+/g, ' ').includes(t); }, text, `"${text}" in the pane`, STEP_MS).then(() => true, () => false);
  // Its input box's last line, whichever of its forms this version draws.
  const waiting = (m) => m.waitFor(() => { const r = document.querySelector('.xterm-rows'); return !!r && /\? for shortcuts|shift\+tab to cycle|mode on/.test(r.textContent); }, null, 'Claude Code\'s input box', STEP_MS).then(() => true, () => false);
  const say = async (m, i) => {
    await m.page.click('.xterm-screen');
    await m.page.keyboard.type(TURNS[i].prompt);
    await sleep(500);
    await m.page.keyboard.press('Enter');
    return shows(m, TURNS[i].answer);
  };
  const offer = async (m) => {
    await m.waitFor(() => document.querySelectorAll('#resumeHost .resume-row').length > 0, null, 'the offer', STEP_MS).catch(() => {});
    return m.page.$$eval('#resumeHost .resume-row', (ns) => ns.map((n) => n.textContent));
  };
  const facts = () => JSON.stringify({ turns: service.turns, problems: service.problems, other: service.other });
  // Closing Mako ends Claude Code at once (taskkill), so each answer must be in the conversation's file
  // first, not only on the screen: otherwise a slow write would look like a Resume that lost it.
  const saved = async (i, label) => {
    const holding = () => Object.values(conversations(ctx.paths.home)).some((f) => readConversation(f).has(TURNS[i].answer));
    const until = Date.now() + STEP_MS;
    while (!holding() && Date.now() < until) await sleep(100);
    return ctx.check(label, holding(), Object.keys(conversations(ctx.paths.home)).join() || 'no conversation file');
  };

  // ---- 1. a conversation ----
  let m = await start();
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  await m.page.click('.tab[data-tab="terminals"]');
  const up = await waiting(m);
  ctx.check('1: a real Claude Code started in the pane and is waiting for a prompt', up, await screen(m));
  if (!up) { await close(m); return; }
  const first = await say(m, 0);
  ctx.check('1: the first prompt is answered', first, `${await screen(m)} | ${facts()}`);
  if (!first || !await saved(0, '1: and the answer is saved in a conversation file')) { await close(m); return; }
  const id = (records()[0] || {}).sessionId;
  ctx.check('1: Claude Code keeps the conversation under the session ID Mako recorded, and no other',
    records().length === 1 && Object.keys(conversations(ctx.paths.home)).join() === id, `${id} | ${Object.keys(conversations(ctx.paths.home)).join()}`);
  const pinned = ctx.readJson(path.join(INSTALL, 'package.json')).dependencies['@anthropic-ai/claude-code'];
  const file = conversations(ctx.paths.home)[id];
  const wrote = file ? readConversation(file).versions.join() : 'no file';
  ctx.check(`1: written by the pinned Claude Code, ${pinned}`, wrote === pinned, wrote);
  await close(m);

  if (planted) {
    if (!file) throw new Error('the planted break has no conversation file to take away');
    fs.renameSync(file, path.join(ctx.paths.root, 'taken-away.jsonl'));
  }

  // ---- 2 and 3. Resume ----
  m = await start();
  await m.page.click('.tab[data-tab="terminals"]');
  let rows = await offer(m);
  ctx.check('2: after a restart Mako offers that one pane', rows.length === 1, JSON.stringify(rows));
  if (rows.length !== 1) { await close(m); return; }
  await m.page.click('#resumeHost button:text-is("Resume")');
  const back = await shows(m, planted ? NOT_FOUND : TURNS[0].answer);
  ctx.check(PLANTED, back && !planted, await screen(m));
  if (!back || planted) { await close(m); return; }
  ctx.check('3: and waits for the next prompt', await waiting(m), await screen(m));
  ctx.check('3: the next prompt is answered', await say(m, 1), `${await screen(m)} | ${facts()}`);
  const second = service.turns[1] || {};
  ctx.check('3: Claude Code sent it with the old prompt and its answer in front', second.turn === 1 && String(second.prompts) === '0' && String(second.answers) === '0', facts());
  ctx.check('3: in the same conversation file, with no second one', Object.keys(conversations(ctx.paths.home)).join() === id, Object.keys(conversations(ctx.paths.home)).join());
  if (!await saved(1, '3: and the answer is saved')) { await close(m); return; }
  await close(m);

  // ---- 4. offered again, and Start fresh ----
  m = await start();
  await m.page.click('.tab[data-tab="terminals"]');
  rows = await offer(m);
  ctx.check('4: closed and opened once more, the resumed pane is offered again, once', rows.length === 1, JSON.stringify(rows));
  if (rows.length !== 1) { await close(m); return; }
  await m.page.click('#resumeHost button:text-is("Start fresh")');
  const fresh = await waiting(m);
  ctx.check('4: Start fresh starts Claude Code, waiting for a prompt', fresh, await screen(m));
  if (!fresh) { await close(m); return; }
  ctx.check('4: a prompt there is answered', await say(m, 2), `${await screen(m)} | ${facts()}`);
  const third = service.turns[2] || {};
  ctx.check('4: Claude Code sent it with nothing of the old conversation', third.turn === 2 && String(third.prompts) === '' && String(third.answers) === '', facts());
  await saved(2, '4: and the answer is saved');
  const files = Object.keys(conversations(ctx.paths.home));
  ctx.check('4: in a conversation file of its own, beside the old one', files.length === 2 && files.includes(id), files.join());

  ctx.check('the stand-in saw exactly these three prompts, and refused nothing', service.turns.length === 3 && service.problems.length === 0, facts());
  await close(m);
  if (!ctx.isWindows) ctx.check('the pane was started as Blue\'s is (Windows only: through PowerShell)', false, `this is ${process.platform}; everything above it ran`);
}

/** The planted launch is right only when its one failure is the check the break spoils. Pure. */
function plantedVerdict(result) {
  if (result.error) return `the planted launch did not finish: ${result.error}`;
  const bad = result.checks.filter((c) => !c.ok);
  if (bad.length === 1 && bad[0].label === PLANTED && String(bad[0].detail).includes(NOT_FOUND)) return null;
  return `the planted break should fail exactly "${PLANTED}", with "${NOT_FOUND}" in the pane; failed: ${bad.map((c) => `${c.label}${c.detail ? ` (${c.detail})` : ''}`).join('; ') || 'nothing'}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-claude-resume: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const first = await runScenario(scenario({ planted: false }), opts);
  const { failures } = verdict([first], { ci: process.env.GITHUB_ACTIONS === 'true' });
  // A first launch that threw or timed out may still be running, and would share this process's environment.
  if (first.error) failures.push('the planted break was not run: the first launch did not finish');
  else {
    process.stdout.write('\n(planted break: one "x" is expected below)\n');
    const wrong = plantedVerdict(await runScenario(scenario({ planted: true }), opts));
    if (wrong) failures.push(wrong);
  }
  process.stdout.write(`\nreal Claude Code resume: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-claude-resume crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { readRequest, streamEvents, startService, claudeEnv, firstRunAnswers, conversations, readConversation, plantedVerdict, PLANTED, NOT_FOUND, TURNS, INSTALL };
