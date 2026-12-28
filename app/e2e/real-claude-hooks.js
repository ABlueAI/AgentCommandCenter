'use strict';
// Run: node app/e2e/real-claude-hooks.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74 (b), the real-hooks check, as far as it goes without a sign-in: a REAL Claude Code, started by
// the real Mako in one of its own panes, runs the hooks Mako installed, and the pane's badge shows
// the right word. The other e2e checks use a stub `claude`, and PR #1105 plays
// recorded messages. Neither has Claude Code itself start the hook on Windows. This does:
//   1. Mako starts as the stable copy in a fresh `mako-e2e-*` profile (cut-checks.js's harness), and
//      Claude status is set up from its own button;
//   2. a Claude pane opened from the Agents grid reads "idle" once Claude Code has started;
//   3. a prompt typed into the pane reads "working" (the stand-in holds its answer until that has been
//      read, so only the hook for a sent prompt can have done it, never the one for a command);
//   4. Claude Code asks for permission to run a command: "needs you";
//   5. "1" (Yes) is typed, the command runs and the turn ends: "turn ended";
//   6. a second prompt gets an error from the service: "failed";
//   7. /exit: "exited".
// Then one more launch with a planted break (the Stop hook taken out of Claude Code's settings after
// set-up): step 5 must fail there, and only step 5, or this run fails.
//
// The service is a stand-in on this machine (startService below): Claude Code is given its address
// and a made-up login, so nothing is signed in, paid for or sent to Anthropic. It answers the first
// prompt with one harmless command and "Done", and the second with an error. It listens on 127.0.0.1
// only, on a free port, answers only requests that carry this run's made-up login, and ends with it.
//
// Windows only, as brain-card-answer.js: pane status uses a Windows named pipe and cmd.exe. Elsewhere
// the same turn is played and the stand-in's side of it checked, and the run then FAILS, saying why.
// Not covered: a signed-in Claude Code, and the reminder a minute after a turn (PR #1105).

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ALLOWED_TOOLS } = require('../authority-level.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-claude');
const STEP_MS = 30000;
const FIRST_PROMPT = 'mako-e2e please make the file';
const SECOND_PROMPT = 'mako-e2e this one fails';
const MADE_FILE = 'mako-e2e-made-up.txt';
// Asked about at every authority level. (A plain redirect into the pane's own folder is not: Medium
// allows edits there, so Claude Code runs it without a question.)
const MAKE_FILE = `node -e "require('fs').writeFileSync('${MADE_FILE}','made up')"`;
const SETUP = '#paneStatusHost .pane-status-setup';
const PLANTED = '5: after the answer the badge reads "turn ended"';

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in service ----

// What the last thing said to the model was: the text of the newest user message.
function lastUserText(body) {
  const users = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && m.role === 'user');
  const last = users[users.length - 1];
  if (!last) return '';
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
}

/** Which answer a request gets. Pure, so app/e2e-real-claude-hooks.test.js checks it. */
function answerFor(body) {
  const names = (Array.isArray(body.tools) ? body.tools : []).map((t) => t && t.name);
  // Claude Code also asks for a title for the session, with no tools: that is not the turn.
  if (!names.length) return { kind: 'text', text: 'Made-up title', turn: false };
  const said = lastUserText(body);
  if (said.includes(SECOND_PROMPT)) return { kind: 'error', turn: true };
  if (said.includes('tool_result')) return { kind: 'text', text: 'Done, made up.', turn: true };
  const shell = ['Bash', 'PowerShell'].find((n) => names.includes(n));
  if (shell) return { kind: 'tool', name: shell, command: MAKE_FILE, turn: true };
  return { kind: 'text', text: 'No shell tool was offered.', turn: true };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const block = answer.kind === 'tool'
    ? [{ type: 'tool_use', id: 'toolu_makoe2emadeup01', name: answer.name, input: {} },
      { type: 'input_json_delta', partial_json: JSON.stringify({ command: answer.command, description: 'Make a made-up file' }) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: 'msg_makoe2emadeup', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block[0] },
    { type: 'content_block_delta', index: 0, delta: block[1] },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: answer.kind === 'tool' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/** A turn's answers wait until release() is called; from then on they come at once. */
async function startService() {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const seen = []; // the kind of each of the turn's answers, and each request refused
  const other = []; // what else was asked for, printed at the end of a run: a newer version may ask more
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, type, message) => json(status, { type: 'error', error: { type, message } });
      if (req.headers.authorization !== `Bearer ${login}`) { seen.push('refused: not this run\'s login'); fail(401, 'authentication_error', 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method !== 'POST' || !url.startsWith('/v1/messages')) { other.push(`${req.method} ${url}`); fail(404, 'not_found_error', 'the stand-in has only /v1/messages'); return; }
      if (url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { seen.push('refused: not JSON'); fail(400, 'invalid_request_error', 'not JSON'); return; }
      const answer = answerFor(body);
      if (answer.turn) seen.push(answer.kind);
      (answer.turn ? released : Promise.resolve()).then(() => {
        if (answer.kind === 'error') { fail(400, 'invalid_request_error', 'a made-up error from the stand-in'); return; }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const e of streamEvents(answer, body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        res.end();
      });
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => seen.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    login, seen, other, release, url: `http://127.0.0.1:${server.address().port}`,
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function scenario({ planted }) {
  return {
    id: planted ? 'real-claude-hooks-planted-break' : 'real-claude-hooks',
    steps: [],
    rows: ['S74'],
    title: planted ? 'the same, with the Stop hook taken out: step 5 must fail' : 'a real Claude Code runs Mako\'s hooks, and the badge follows its turn',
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
        process.stdout.write(`    the stand-in was also asked for: ${[...new Set(service.other)].join(', ') || 'nothing else'}\n`);
      } finally {
        for (const k of Object.keys(process.env)) delete process.env[k];
        Object.assign(process.env, before);
        await service.stop();
      }
    },
  };
}

async function drive(ctx, service, program, planted) {
  const shot = async (m, name) => {
    if (!ctx.opts.artifactsDir) return;
    fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
    await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
  };
  if (!ctx.isWindows) {
    // A Claude pane starts through powershell.exe (app/main.js, pty-start); a stand-in of that name
    // starts the real Claude Code itself, without Mako's subprocess scrub, which on Linux needs a
    // program (bubblewrap) this machine may not have. On Windows the pane starts exactly as Blue's does.
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, `#!/bin/sh\nunset CLAUDE_CODE_SUBPROCESS_ENV_SCRUB\nexec "${program}" --allowedTools '${ALLOWED_TOOLS.medium.join(',')}' --permission-mode default\n`);
    fs.chmodSync(shim, 0o755);
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' }, 'stable');
  const work = ctx.agentWorktree(main, 'real-task');
  ctx.writeJson(path.join(ctx.paths.home, '.claude.json'), firstRunAnswers([main, work]));
  const m = await ctx.launch({ instance: 'stable' });
  // The checks read the pane's words from the page. With WebGL, xterm paints them on a canvas instead
  // (seen on GitHub's Windows machine), so the panes opened below get none and Mako's own fallback
  // (renderer/app.js, "no WebGL here") draws them as text.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  // Closing Mako takes it from the harness, which then has no window to photograph: so a run with a
  // failed check takes its picture here first.
  const close = async () => {
    if (ctx.checks.some((c) => !c.ok)) {
      try { await shot(m, `${ctx.id}-failed.png`); } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
    }
    await m.close();
  };

  // ---- 1. Claude status set up from its own button ----
  const settingsFile = path.join(ctx.paths.home, '.claude', 'settings.json');
  if (ctx.isWindows) {
    await m.page.click('.tab[data-tab="terminals"]');
    const said = async () => `${await m.page.evaluate(() => (document.getElementById('paneStatusHost') || {}).textContent || 'no status control')} | ${(await m.log()).split(/\r?\n/).filter((l) => /pane-status/.test(l)).slice(-3).join(' / ')}`;
    const offered = await m.waitFor((sel) => { const el = document.querySelector(`${sel}.ps-setup-off .pane-status-setup-action`); return !!el && !el.hidden; }, SETUP, 'the Set up button', STEP_MS).then(() => true, () => false);
    ctx.check('1: the Set up button is offered', offered, await said());
    if (!offered) { await close(); return; }
    await m.page.click(`${SETUP} .pane-status-setup-action`);
    const on = await m.waitFor((sel) => !!document.querySelector(`${sel}.ps-setup-on`), SETUP, 'Claude status on', STEP_MS).then(() => true, () => false);
    ctx.check('1: after the click Claude status is on, with the real Claude Code asked for its version', on, await said());
    if (!on) { await close(); return; }
    const pinned = ctx.readJson(path.join(INSTALL, 'package.json')).dependencies['@anthropic-ai/claude-code'];
    ctx.check(`1: and the version it found is the pinned one, ${pinned}`, (await m.log()).split(/\r?\n/).some((l) => /\[pane-status\]/.test(l) && l.includes(pinned)), await said());
    if (planted) {
      const s = ctx.readJson(settingsFile);
      if (!s.hooks || !Array.isArray(s.hooks.Stop) || !s.hooks.Stop.length) throw new Error('the planted break has no Stop hook to take out');
      delete s.hooks.Stop;
      ctx.writeJson(settingsFile, s);
    }
  }

  // ---- 2. a Claude pane, opened by a click ----
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  await m.page.click('.tab[data-tab="terminals"]');
  const screen = () => m.page.evaluate(() => { const r = document.querySelector('.xterm-rows'); return r ? r.textContent.replace(/\s+/g, ' ').slice(-250) : 'no terminal'; });
  const badge = () => m.page.evaluate(() => { const b = document.querySelector('.pane-status-badge'); return b ? `${b.textContent.trim()} (${b.getAttribute('title')})` : 'no badge'; });
  const reads = async (label, word) => {
    if (!ctx.isWindows) return;
    const ok = await m.waitFor((w) => { const t = document.querySelector('.pane-status-badge .pane-status-text'); return !!t && t.textContent === w; }, word, `the badge "${word}"`, STEP_MS).then(() => true, () => false);
    ctx.check(label, ok, ok ? '' : `badge: ${await badge()} | service: ${service.seen.join(', ') || 'nothing asked'} | screen: ${await screen()}`);
  };
  const shows = (text, label) => m.waitFor((t) => { const r = document.querySelector('.xterm-rows'); return !!r && r.textContent.replace(/\s+/g, ' ').includes(t); }, text, label, STEP_MS).then(() => true, () => false);
  const type = async (text) => { await m.page.keyboard.type(text); await sleep(500); await m.page.keyboard.press('Enter'); };

  // Its input box's last line, whichever of its two forms this version draws.
  const started = await m.waitFor(() => { const r = document.querySelector('.xterm-rows'); return !!r && /\? for shortcuts|shift\+tab to cycle|mode on/.test(r.textContent); }, null, 'Claude Code\'s input box', STEP_MS).then(() => true, () => false);
  ctx.check('2: a real Claude Code started in the pane and is waiting for a prompt', started, await screen());
  if (!started) { await close(); return; }
  await reads('2: the badge reads "idle"', 'idle');
  await m.page.click('.xterm-screen');

  // ---- 3 to 5. one turn: working, needs you, turn ended ----
  await type(FIRST_PROMPT);
  await reads('3: after the prompt the badge reads "working"', 'working');
  service.release();
  const asked = await shows('Do you want to proceed?', 'the permission question');
  ctx.check('4: Claude Code asks for permission to run the command', asked, `service: ${service.seen.join(', ')} | screen: ${await screen()}`);
  if (!asked) { await close(); return; }
  await reads('4: while it asks the badge reads "needs you"', 'needs you');
  ctx.check('4: and nothing has run yet', !fs.existsSync(path.join(work, MADE_FILE)));
  await shot(m, 'real-claude-hooks-needs-you.png');
  await sleep(2000); // Claude Code takes no answer in the first moment a question is up
  await m.page.keyboard.press('1');
  const done = await shows('Done, made up.', 'the end of the turn');
  ctx.check('5: the answer reached Claude Code: the command ran and the turn ended', done && fs.existsSync(path.join(work, MADE_FILE)), await screen());
  await reads(PLANTED, 'turn ended');

  // ---- 6. a turn the service refuses ----
  await type(SECOND_PROMPT);
  const refused = await shows('a made-up error from the stand-in', 'the service\'s error');
  ctx.check('6: the second prompt got the stand-in\'s error', refused, await screen());
  await reads('6: the badge reads "failed"', 'failed');

  // ---- 7. the end of the session ----
  await type('/exit');
  await reads('7: after /exit the badge reads "exited"', 'exited');

  // Claude Code asks again a few times after an error, so the errors are not counted.
  ctx.check('the stand-in saw exactly this run: a command, its result, then only the error', /^tool,text(,error)+$/.test(service.seen.join(',')), service.seen.join(', '));
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  await close();
  if (!ctx.isWindows) ctx.check('the badge was read (Windows only: pane status uses a Windows named pipe and cmd.exe)', false, `this is ${process.platform}; everything above it ran`);
}

/** The planted launch is right only when its one failure is the check the break spoils. Pure. */
function plantedVerdict(result) {
  if (result.error) return `the planted launch did not finish: ${result.error}`;
  const bad = result.checks.filter((c) => !c.ok);
  return bad.length === 1 && bad[0].label === PLANTED ? null : `the planted break should fail exactly "${PLANTED}"; failed: ${bad.map((c) => `${c.label}${c.detail ? ` (${c.detail})` : ''}`).join('; ') || 'nothing'}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-claude-hooks: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const first = await runScenario(scenario({ planted: false }), opts);
  const { failures } = verdict([first], { ci: process.env.GITHUB_ACTIONS === 'true' });
  // A first launch that threw or timed out may still be running, and would share this process's environment.
  if (first.error) failures.push('the planted break was not run: the first launch did not finish');
  else if (process.platform === 'win32') {
    process.stdout.write('\n(planted break: one "x" is expected below)\n');
    const wrong = plantedVerdict(await runScenario(scenario({ planted: true }), { ...opts, artifactsDir: null }));
    if (wrong) failures.push(wrong);
  }
  process.stdout.write(`\nreal Claude Code hooks: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-claude-hooks crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { answerFor, streamEvents, startService, claudeEnv, firstRunAnswers, plantedVerdict, PLANTED, FIRST_PROMPT, SECOND_PROMPT, INSTALL };
