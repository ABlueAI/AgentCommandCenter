'use strict';
// Run: node app/e2e/real-claude-stop.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74 (b): Mako's two ways to stop an agent, against a REAL Claude Code in a pane of the real Mako.
// Pause all and the permission card's Deny each send one Esc. The other checks show that the Esc is
// sent (pause-all.test.js, brain-card-answer.js); none shows that Claude Code then stops. This does:
//   1. Mako starts as the stable copy in a fresh `mako-e2e-*` profile (cut-checks.js's harness), and
//      Claude status is set up from its own button: Pause all and the card both need it;
//   2. Claude Code asks to run a command; "Deny" is clicked on the brain tab's card: the command never
//      runs, and Claude Code asks the service for nothing more;
//   3. Claude Code is in the middle of an answer that has no end; "Pause all" is clicked: Claude Code
//      drops the answer (the service sees its connection closed) and is still there;
//   4. "Resume all" is clicked: Mako starts nothing by itself; the next prompt is answered;
//   5. a command Claude Code was allowed to run is running, one that has no end of its own for a
//      minute; "Pause all" is clicked: the command stops too, and one more prompt is answered.
// Then one more launch with a planted break (the hook for a sent prompt taken out of Claude Code's
// settings, so Mako never learns that the pane is working and Pause all skips it): step 3's stop must
// fail there, and only it, or this run fails.
//
// The service is a stand-in on this machine (startService below): Claude Code is given its address
// and a made-up login, so nothing is signed in, paid for or sent to Anthropic. It listens on
// 127.0.0.1 only, on a free port, answers only requests that carry this run's made-up login, and ends
// with it.
//
// Windows only, as brain-card-answer.js: Claude status uses a Windows named pipe and cmd.exe. Elsewhere
// Mako can't know that a pane is working, so Esc is typed into the pane instead of each click, which
// still shows what Claude Code does with it, and the run then FAILS, saying why.
// Not covered: a command allowed only after the pane's badge has turned "needs you" (about 6 seconds
// after the question). By the code the badge then stays there while the command runs, and Pause all
// leaves such a pane alone (issue #1153); step 5 allows its command sooner. Nor a signed-in Claude
// Code, a pane with a role, several working panes at once, a subagent, and the Claude Code version on
// Blue's PCs, which updates itself.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ALLOWED_TOOLS } = require('../authority-level.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-claude');
const STEP_MS = 30000;
const MADE_FILE = 'mako-e2e-made-up.txt';
const BEAT_FILE = 'mako-e2e-beat.txt';
// What each prompt gets. Both commands are asked about at every authority level.
const PROMPTS = Object.freeze({
  denied: 'mako-e2e please make the file',
  endless: 'mako-e2e tell the story with no end',
  afterPause: 'mako-e2e say the word heron',
  running: 'mako-e2e run the long command',
  last: 'mako-e2e say the word otter',
});
const ANSWERS = Object.freeze({ afterPause: 'Heron, made up.', last: 'Otter, made up.' });
const COMMANDS = Object.freeze({
  denied: `node -e "require('fs').writeFileSync('${MADE_FILE}','made up')"`,
  // A letter every 200 ms, so a file that stops growing is a command that stopped. It ends by itself
  // after a minute: a stop that fails leaves nothing behind for good.
  running: `node -e "setInterval(()=>require('fs').appendFileSync('${BEAT_FILE}','x'),200);setTimeout(()=>process.exit(),60000)"`,
});
const SETUP = '#paneStatusHost .pane-status-setup';
const DENY = '#makoPanel-brain .mk-card[data-kind="permission"] button[data-action="deny"]';
// How the pinned version starts its request for a session's title (seen in 2.1.346's own requests).
const TITLE_WORDS = 'You are naming a coding session';
const PLANTED = '3: Claude Code dropped the answer it was in the middle of';

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in service ----

/** Which answer a request gets, from its newest user message. Pure, so app/e2e-real-claude-stop.test.js checks it. */
function answerFor(body) {
  const names = (Array.isArray(body && body.tools) ? body.tools : []).map((t) => t && t.name);
  // Claude Code also asks for a title for the session, with no tools: that is not a turn. Known by its
  // own words, so that any other request with no tools counts as one, and fails the step it comes in.
  if (!names.length) {
    const title = JSON.stringify((body && body.system) || '').includes(TITLE_WORDS);
    return title ? { name: 'title', kind: 'text', text: 'Made-up title', turn: false } : { name: 'a request with no tools', kind: 'text', text: 'Not expected, made up.', turn: true };
  }
  const users = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && m.role === 'user');
  const last = users[users.length - 1];
  const said = !last ? '' : (typeof last.content === 'string' ? last.content : JSON.stringify(last.content));
  // A stopped prompt can share a message with the next one, so the last of them counts.
  const [name, at] = Object.keys(PROMPTS).map((k) => [k, said.lastIndexOf(PROMPTS[k])]).reduce((a, b) => (b[1] > a[1] ? b : a));
  // The result of a command with no new prompt: Claude Code went on by itself, which no step wants.
  if (at < 0) return { name: said.includes('tool_result') ? 'went on by itself' : 'none of this run\'s prompts', kind: 'text', text: 'Not expected, made up.', turn: true };
  if (name === 'endless') return { name, kind: 'endless', turn: true };
  if (!COMMANDS[name]) return { name, kind: 'text', text: ANSWERS[name], turn: true };
  const shell = ['Bash', 'PowerShell'].find((n) => names.includes(n));
  return shell ? { name, kind: 'tool', tool: shell, command: COMMANDS[name], turn: true } : { name: 'no shell tool was offered', kind: 'text', text: 'No shell tool was offered.', turn: true };
}

/** The answer as the events of Anthropic's streaming Messages API: before its text, and after it. */
function streamEvents(answer, model) {
  const tool = answer.kind === 'tool';
  const block = tool
    ? [{ type: 'tool_use', id: `toolu_${crypto.randomBytes(8).toString('hex')}`, name: answer.tool, input: {} },
      { type: 'input_json_delta', partial_json: JSON.stringify({ command: answer.command, description: 'A made-up command' }) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text || 'Once, ' }];
  return [
    { type: 'message_start', message: { id: `msg_${crypto.randomBytes(8).toString('hex')}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block[0] },
    { type: 'content_block_delta', index: 0, delta: block[1] },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/**
 * Whether Claude Code has asked for these turns only, since a moment when it had asked for `titles`
 * titles. One more title may come: it is sent about a quarter of a second after an Esc, so on either
 * side of that moment. It names the session and goes on with nothing. Pure.
 */
function nothingMore(service, names, titles) {
  return service.turns.join() === names.join() && service.titles.length <= titles + 1;
}

async function startService() {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const turns = [];    // the name of each turn asked for, in order
  const titles = [];   // requests for the session's title: each step's "nothing more" allows one, see nothingMore()
  const endless = { parts: 0, dropped: false }; // the answer with no end: what was sent, and whether Claude Code let go of it
  const problems = []; // requests refused, and the stand-in's own errors
  const other = [];    // what else was asked for, printed at the end of a run: a newer version may ask more
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy()); // Claude Code letting go mid-request; a missing answer fails its own check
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
      const answer = answerFor(body);
      (answer.turn ? turns : titles).push(answer.name);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      const events = streamEvents(answer, body.model);
      if (answer.kind !== 'endless') { events.forEach(send); res.end(); return; }
      events.slice(0, 3).forEach(send);
      const more = setInterval(() => { endless.parts += 1; send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `part ${endless.parts}, ` } }); }, 250);
      res.on('close', () => { clearInterval(more); endless.dropped = true; });
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => problems.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    login, turns, titles, endless, problems, other, url: `http://127.0.0.1:${server.address().port}`,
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
    if (!/^(ANTHROPIC|CLAUDE)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$|^AWS_|TOKEN|SECRET|PASSWORD|CREDENTIAL|_KEY$/i.test(k)) env[k] = v;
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

/** Waits until test() is true; false if it never is. */
async function until(test, ms) {
  const end = Date.now() + (ms || STEP_MS);
  while (!test()) { if (Date.now() > end) return false; await sleep(100); }
  return true;
}

function scenario({ planted }) {
  return {
    id: planted ? 'real-claude-stop-planted-break' : 'real-claude-stop',
    steps: [],
    rows: ['S74'],
    title: planted ? 'the same Pause all, with the hook for a sent prompt taken out: the stop must be seen to fail' : 'Deny and Pause all really stop a real Claude Code, and it goes on after Resume all',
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
  // The checks read the pane's words from the page. With WebGL, xterm paints them on a canvas instead,
  // so the panes opened below get none and Mako's own fallback draws them as text.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  // GitHub's Windows screen is 1024 by 768, where a new pane is only 11 rows high, too low for the brain
  // tab to read a permission question. Zoomed out before the pane opens, the question fits.
  await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setZoomFactor(0.5)));
  const facts = () => `turns: ${service.turns.join(', ') || 'none'} (and ${service.titles.length} for a title) | endless answer: ${JSON.stringify(service.endless)} | ${service.problems.join(', ') || 'no problems'}`;
  const screen = () => m.page.evaluate(() => { const r = document.querySelector('.xterm-rows'); return r ? r.textContent.replace(/\s+/g, ' ').slice(-250) : 'no terminal'; });
  const badge = () => m.page.evaluate(() => { const b = document.querySelector('.pane-status-badge'); return b ? `${b.textContent.trim()} (${b.getAttribute('title')})` : 'no badge'; });
  const logLines = async (re) => (await m.log()).split(/\r?\n/).filter((l) => re.test(l));
  // Closing Mako takes it from the harness, which then has no window to photograph: so a run with a
  // failed check takes its picture here first, with Mako's own words.
  const close = async () => {
    if (ctx.checks.some((c) => !c.ok)) {
      process.stdout.write(`    ${facts()}\n    screen: ${await screen()}\n    badge: ${await badge()}\n${(await logLines(/./)).slice(-12).map((l) => `      ${l.slice(0, 300)}\n`).join('')}`);
      if (ctx.opts.artifactsDir) try {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-failed.png`), timeout: 10000 });
      } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
    }
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
  };
  const see = (fn, arg, label) => m.waitFor(fn, arg, label, STEP_MS).then(() => true, (e) => { process.stdout.write(`    (not seen: ${label}: ${oneLine(e)})\n`); return false; });
  // Nothing more was asked of the service for a while after a stop.
  const quiet = async (label, ms, names) => {
    const { length } = service.titles;
    await sleep(ms);
    ctx.check(label, nothingMore(service, names, length), facts());
  };
  const shows = (text) => see((t) => { const r = document.querySelector('.xterm-rows'); return !!r && r.textContent.replace(/\s+/g, ' ').includes(t); }, text, `"${text}" in the pane`);
  // The control room's own tabs are out of sight while the brain tab shows.
  const terminals = async () => { await m.page.click('#makoTab-control'); await m.page.click('.tab[data-tab="terminals"]'); };
  const say = async (name) => {
    await m.page.click('.xterm-screen');
    await m.page.keyboard.type(PROMPTS[name]);
    await sleep(500);
    await m.page.keyboard.press('Enter');
  };
  // Pause all and the card act on the status Mako has for the pane, so each click waits for it.
  const reads = async (label, word) => {
    if (!ctx.isWindows) return true;
    const ok = await see((w) => { const t = document.querySelector('.pane-status-badge .pane-status-text'); return !!t && t.textContent === w; }, word, `the badge "${word}"`);
    return ctx.check(label, ok, `badge: ${await badge()} | ${facts()}`);
  };
  const typeEsc = async () => { await terminals(); await m.page.click('.xterm-screen'); await m.page.keyboard.press('Escape'); };
  const pauseAll = async (label, escs) => {
    const before = (await logLines(/^\[pause-all\] paused/)).length;
    await m.page.click('#makoPauseAll');
    if (!ctx.isWindows) { await typeEsc(); return; }
    const want = `[pause-all] paused: Esc requested for ${escs} working pane(s)`;
    const said = (await logLines(/^\[pause-all\] paused/)).slice(before);
    ctx.check(label, said.length === 1 && said[0].startsWith(want), (await logLines(/pause-all/)).join(' / ') || 'nothing in Logs');
  };
  const resumeAll = async (label) => {
    await m.page.click('#makoPauseAll');
    const off = await see(() => document.documentElement.getAttribute('data-mako-paused') === 'off', null, 'Pause all off');
    ctx.check(label, off);
  };
  const answered = async (label, name) => {
    await say(name);
    const got = await shows(ANSWERS[name]);
    return ctx.check(label, got, `${await screen()} | ${facts()}`);
  };

  // ---- 1. Claude status set up, and a Claude pane ----
  if (ctx.isWindows) {
    await terminals();
    const said = async () => (await logLines(/pane-status/)).slice(-3).join(' / ');
    const offered = await see((sel) => { const el = document.querySelector(`${sel}.ps-setup-off .pane-status-setup-action`); return !!el && !el.hidden; }, SETUP, 'the Set up button');
    if (offered) await m.page.click(`${SETUP} .pane-status-setup-action`);
    const on = offered && await see((sel) => !!document.querySelector(`${sel}.ps-setup-on`), SETUP, 'Claude status on');
    if (!ctx.check('1: Claude status is set up from its own button', on, `${offered ? 'clicked' : 'not offered'} | ${await said()}`)) { await close(); return; }
    if (planted) {
      const file = path.join(ctx.paths.home, '.claude', 'settings.json');
      const s = ctx.readJson(file);
      if (!s.hooks || !Array.isArray(s.hooks.UserPromptSubmit) || !s.hooks.UserPromptSubmit.length) throw new Error('the planted break has no UserPromptSubmit hook to take out');
      delete s.hooks.UserPromptSubmit;
      ctx.writeJson(file, s);
    }
  }
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  await terminals();
  // Its input box's last line, whichever of its forms this version draws.
  const started = await see(() => { const r = document.querySelector('.xterm-rows'); return !!r && /\? for shortcuts|shift\+tab to cycle|mode on/.test(r.textContent); }, null, 'Claude Code\'s input box');
  if (!ctx.check('1: a real Claude Code started in the pane and is waiting for a prompt', started, await screen())) { await close(); return; }

  // ---- 2. Deny on the brain tab's card ----
  if (!planted) {
    await say('denied');
    if (!ctx.check('2: Claude Code asks for permission to run the command', await shows('Do you want to proceed?'), `${facts()} | ${await screen()}`)) { await close(); return; }
    await sleep(2000); // Claude Code takes no answer in the first moment a question is up
    await m.page.click('#makoTab-brain');
    if (ctx.isWindows) {
      const card = await see((sel) => !!document.querySelector(sel), DENY, 'the permission card');
      if (!ctx.check('2: the brain tab shows the permission card with Deny', card, `badge: ${await badge()}`)) { await close(); return; }
      await m.page.click(DENY);
    } else await typeEsc();
    await terminals();
    const gone = await see(() => { const r = document.querySelector('.xterm-rows'); return !!r && !r.textContent.includes('Do you want to proceed?'); }, null, 'the question gone');
    ctx.check('2: after Deny the question is gone from the pane', gone, await screen());
    await quiet('2: Claude Code asks the service for nothing more', 3000, ['denied']);
    ctx.check('2: and the command never ran', !fs.existsSync(path.join(work, MADE_FILE)));
    process.stdout.write(`    (3 s after Deny the badge reads: ${await badge()})\n`);
  }

  // ---- 3. Pause all, in the middle of an answer ----
  await say('endless');
  if (!ctx.check('3: Claude Code is in the middle of an answer', await until(() => service.endless.parts >= 8) && !service.endless.dropped, `${facts()} | ${await screen()}`)) { await close(); return; }
  if (!planted && !await reads('3: and its badge reads "working"', 'working')) { await close(); return; }
  await pauseAll(`3: Pause all says it sent Esc to ${planted ? 'no pane' : 'the one working pane'}`, planted ? 0 : 1);
  const dropped = await until(() => service.endless.dropped, 10000);
  ctx.check(PLANTED, dropped, facts());
  if (!dropped || planted) { await close(); return; }
  const { parts } = service.endless;
  await quiet('3: it asks for nothing more', 3000, ['denied', 'endless']);
  ctx.check('3: and its answer did not go on', service.endless.parts === parts, facts());
  process.stdout.write(`    (3 s after Pause all the badge reads: ${await badge()})\n`);

  // ---- 4. Resume all ----
  await resumeAll('4: Resume all ends the pause');
  await quiet('4: Mako starts nothing by itself', 3000, ['denied', 'endless']);
  if (!await answered('4: Claude Code is still there, and the next prompt is answered', 'afterPause')) { await close(); return; }

  // ---- 5. Pause all, while a command runs ----
  await say('running');
  if (!ctx.check('5: Claude Code asks for permission to run the long command', await shows('Do you want to proceed?'), `${facts()} | ${await screen()}`)) { await close(); return; }
  await sleep(2000);
  await m.page.keyboard.press('1');
  const beat = path.join(work, BEAT_FILE);
  const beats = () => (fs.existsSync(beat) ? fs.statSync(beat).size : 0);
  if (!ctx.check('5: allowed in the pane, the command runs', await until(() => beats() > 5), `${beats()} beats | ${await screen()}`)) { await close(); return; }
  if (!await reads('5: and its badge reads "working"', 'working')) { await close(); return; }
  await pauseAll('5: Pause all says it sent Esc to the one working pane', 1);
  await sleep(5000); // the time a stop may take
  const then = beats();
  await quiet('5: Claude Code asks the service for nothing more', 3000, ['denied', 'endless', 'afterPause', 'running']);
  ctx.check('5: and the command stopped too', beats() === then, `${then} beats 5 s after Pause all, ${beats()} 3 s later`);
  await resumeAll('5: Resume all ends the pause');
  await answered('5: Claude Code is still there, and one more prompt is answered', 'last');

  const want = Object.keys(PROMPTS).join();
  ctx.check('the stand-in saw exactly these five prompts, and refused nothing', service.turns.join() === want && service.problems.length === 0, facts());
  if (!ctx.isWindows) ctx.check('Mako\'s own clicks sent the Esc (Windows only: Claude status uses a Windows named pipe and cmd.exe)', false, `this is ${process.platform}; Esc was typed into the pane instead`);
  await close();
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
    else { process.stderr.write(`real-claude-stop: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const first = await runScenario(scenario({ planted: false }), opts);
  const { failures } = verdict([first], { ci: process.env.GITHUB_ACTIONS === 'true' });
  // A first launch that threw or timed out may still be running, and would share this process's environment.
  if (first.error) failures.push('the planted break was not run: the first launch did not finish');
  else if (process.platform === 'win32') {
    process.stdout.write('\n(planted break: one "x" is expected below)\n');
    const wrong = plantedVerdict(await runScenario(scenario({ planted: true }), opts));
    if (wrong) failures.push(wrong);
  }
  process.stdout.write(`\nreal Claude Code stop: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-claude-stop crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { TITLE_WORDS, answerFor, nothingMore, streamEvents, startService, claudeEnv, firstRunAnswers, plantedVerdict, PLANTED, PROMPTS, ANSWERS, COMMANDS, INSTALL };
