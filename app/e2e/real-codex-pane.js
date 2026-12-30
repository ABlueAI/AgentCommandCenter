'use strict';
// Run: node app/e2e/real-codex-pane.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-codex (the pinned Codex CLI).
//
// S74 (b), a Codex pane: the older checks only compare the command Mako writes. This opens a REAL
// Codex CLI in a pane of the real Mako, in one run of the app:
//   1. this Codex reads Mako's apps-off option as "apps off" (its own `features list`; that the pane's
//      line holds the option is pinned in app/fence-launch-flags.test.js);
//   2. in a + Shell pane, Codex started with that option alone, as Mako did before this check, stops at
//      a question about its shared background server. This is the planted break: were the question
//      gone, the fix below would no longer be needed, and the run fails to say so. It also leaves the
//      server running, as Blue's own Codex would;
//   3. Agents > Codex on an agent's card: the pane asks nothing and waits for a prompt;
//   4. one prompt reaches the service once, from the agent's own folder, and its answer shows;
//   5. the background server was left running: opening the pane didn't restart or stop it.
//
// The service is a stand-in on this machine (startService below): Codex is given its address and a
// made-up login, so nothing is signed in, paid for or sent to OpenAI. It listens on 127.0.0.1 only,
// on a free port, answers only requests that carry this run's made-up login, and ends with it.
//
// The background server refuses to start for an administrator, and GitHub's Windows machine works as one,
// so CI starts this whole run as an ordinary user (.github/workflows/real-codex-pane.yml), as Mako runs
// on Blue's PC. Run as an administrator, step 2 fails, and says so.
//
// On Windows the pane starts exactly as Blue's does. Elsewhere PowerShell 7 (`pwsh`, on PATH) stands in
// for powershell.exe, and the run then FAILS, saying why. Not covered: a signed-in Codex and its apps, a
// Codex installed another way than with npm, and the version on Blue's PCs once it moves on.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
// Helper programs go through Mako's shared process boundary (helper-programs.test.js).
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');
const { CODEX_APPS_OFF_ARGS } = require('../connector-launch.js');

const INSTALL = path.join(__dirname, 'real-codex');
const STEP_MS = 45000;
const TURN = Object.freeze({ prompt: 'mako-e2e keep the word heron', answer: 'Heron noted, made up.' });
const QUESTION = 'Background server has incompatible feature settings';
const READY = 'Ask Codex to do anything';
const LOGIN_KEY = 'MAKO_E2E_STANDIN_LOGIN';

/** The pinned Codex's npm launcher (codex.js), never one found on PATH. */
function codexLauncher() {
  const file = path.join(INSTALL, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (!fs.existsSync(file)) throw new Error('the pinned Codex CLI is not installed: run "npm ci --ignore-scripts" in app/e2e/real-codex');
  return file;
}

/** What a request asks: whether its newest user message is exactly our prompt, and the folder it names. Pure. */
function readRequest(body) {
  const list = Array.isArray(body && body.input) ? body.input.filter((m) => m && m.type === 'message' && m.role === 'user') : [];
  const texts = list.map((m) => (Array.isArray(m.content) ? m.content : []).map((c) => (c && typeof c.text === 'string' ? c.text : '')).join(''));
  const cwd = texts.map((t) => /<cwd>([^<]*)<\/cwd>/.exec(t)).filter(Boolean).map((m) => m[1]).pop() || null;
  return { ours: texts.length > 0 && texts[texts.length - 1].trim() === TURN.prompt, cwd };
}

/** Whether the pane's words show Codex's input box and not a question over it. Pure. */
function ready(words) { return words.includes(READY) && !words.includes(QUESTION) && !/Sign in with|Update available/.test(words); }

/** One text answer as the events of OpenAI's streaming Responses API. */
function streamEvents(text) {
  const id = `resp_${crypto.randomBytes(8).toString('hex')}`;
  return [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text }] } },
    { type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } },
  ];
}

async function startService() {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const turns = [];    // the folder of each request that holds our prompt
  const problems = []; // requests refused, and the stand-in's own errors
  const other = [];    // what else was asked for, printed at the end: a newer version may ask more
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy()); // closing Mako ends Codex mid-request; a missing answer fails its own check
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const fail = (status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message } })); };
      if (req.headers.authorization !== `Bearer ${login}`) { problems.push('refused: not this run\'s login'); fail(401, 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method !== 'POST' || url !== '/v1/responses') { other.push(`${req.method} ${url}`); fail(404, 'the stand-in has only /v1/responses'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { problems.push('refused: not JSON'); fail(400, 'not JSON'); return; }
      const asked = readRequest(body);
      if (asked.ours) turns.push(asked.cwd); else other.push('a request that is not the prompt (the session\'s title)');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(asked.ours ? TURN.answer : 'Made-up title')) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => problems.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    login, turns, problems, other, url: `http://127.0.0.1:${server.address().port}/v1`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/**
 * The environment Mako is started with, and so its panes. Every OpenAI or Codex name and every proxy
 * this machine has is left out first (a builder's own login must never reach the pane or a real service),
 * and Codex's own folder is named outright: Windows may not look for it under a changed USERPROFILE.
 */
function codexEnv(base, service, binDir, codexHome) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(OPENAI|CODEX)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, { PATH: [binDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter), [LOGIN_KEY]: service.login, CODEX_HOME: codexHome });
}

/** Codex's config: the stand-in as its service, and its first-run questions already answered. Pure. */
function codexConfig(url, folders) {
  const names = [...new Set(folders.flatMap((f) => [f, f.toLowerCase()]))];
  if (names.some((f) => /['\r\n]/.test(f))) throw new Error('a folder name does not fit a TOML literal');
  return [
    'model = "gpt-5.5"', 'model_provider = "standin"', 'check_for_update_on_startup = false',
    '[notice.model_migrations]', '"gpt-5.5" = "gpt-6-sol"',
    '[model_providers.standin]', 'name = "standin"', `base_url = "${url}"`, `env_key = "${LOGIN_KEY}"`, 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0',
    '[analytics]', 'enabled = false', '[windows]', 'sandbox = "unelevated"',
    ...names.flatMap((f) => [`[projects.'${f}']`, 'trust_level = "trusted"']), '',
  ].join('\n');
}

/** `codex features list`: whether the feature "apps" is on (true, false, or null when it isn't listed). Pure. */
function appsFeature(text) {
  const m = /^apps\s.*\s(true|false)\s*$/m.exec(String(text));
  return m ? m[1] === 'true' : null;
}

/**
 * Ends this run's own background server, and its updater, which `daemon stop` leaves running.
 */
function stopServer(ctx, codex, codexHome) {
  const dir = path.join(codexHome, 'app-server-daemon');
  if (!fs.existsSync(dir)) return; // none was started
  const step = (label, fn) => { try { fn(); } catch (e) { ctx.check(label, false, oneLine(e)); } };
  step('the background server this run started was stopped', () => codex(['app-server', 'daemon', 'stop']));
  step('and so was its updater', () => {
    const file = path.join(dir, 'daemon-updater.pid');
    if (!fs.existsSync(file)) return;
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(pid) || pid < 2) throw new Error('its process number could not be read');
    try { process.kill(pid); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => { try { return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase(); } catch { return false; } };

const scenario = {
  id: 'real-codex-pane',
  steps: [],
  rows: ['S74'],
  title: 'a real Codex opens in a pane with Mako\'s apps-off option, asks nothing and answers',
  async run(ctx) {
    const { opts } = ctx;
    const launcher = codexLauncher();
    const service = await startService();
    const before = { ...process.env };
    const codexHome = path.join(ctx.paths.home, '.codex');
    try {
      const env = codexEnv(before, service, path.join(INSTALL, 'node_modules', '.bin'), codexHome);
      fs.mkdirSync(codexHome, { recursive: true });
      // The harness starts Mako with this process's own environment.
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, env);
      const codex = (args) => helpers.execFileSync(process.execPath, [launcher, ...args], { env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
      let threw = true;
      try { await drive(ctx, service, codex, codexHome); threw = false; } finally {
        // Closing takes Mako from the harness, which then has no window to photograph.
        if (opts.artifactsDir && (threw || ctx.checks.some((c) => !c.ok))) {
          try { fs.mkdirSync(opts.artifactsDir, { recursive: true }); await ctx.screenshotAll(opts.artifactsDir); } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
        }
        // The background server outlives its panes, and would hold this run's folder.
        try { await ctx.closeAll(); } finally { stopServer(ctx, codex, codexHome); }
      }
    } finally {
      process.stdout.write(`    the stand-in was also asked for: ${[...new Set(service.other)].join(', ') || 'nothing else'}\n`);
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, before);
      await service.stop();
    }
  },
};

async function drive(ctx, service, codex, codexHome) {
  if (!ctx.isWindows) {
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, '#!/bin/sh\nexec pwsh "$@"\n');
    fs.chmodSync(shim, 0o755);
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' });
  const work = ctx.agentWorktree(main, 'real-task');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), codexConfig(service.url, [main, work].flatMap((f) => [f, fs.realpathSync.native(f)])));

  // ---- 1. what this Codex makes of Mako's option ----
  const pinned = ctx.readJson(path.join(INSTALL, 'package.json')).dependencies['@openai/codex'];
  const version = codex(['--version']).trim();
  ctx.check(`1: this is the pinned Codex, ${pinned}`, version === `codex-cli ${pinned}`, version);
  const plain = appsFeature(codex(['features', 'list']));
  const off = appsFeature(codex([...CODEX_APPS_OFF_ARGS, '--no-daemon', 'features', 'list']));
  ctx.check('1: its apps are on by default, and Mako\'s option turns them off', plain === true && off === false, `default ${plain}, with the option ${off}`);

  const m = await ctx.launch();
  // The checks read the pane's words from the page. With WebGL, xterm paints them on a canvas instead,
  // so the panes opened below get none and Mako's own fallback draws them as text.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  // Always the pane opened last.
  const screen = () => m.page.evaluate(() => { const r = [...document.querySelectorAll('.term-pane .xterm-rows')].pop(); return r ? r.textContent.replace(/\s+/g, ' ').slice(-600) : 'no terminal'; });
  const shows = (text, ms) => m.waitFor((t) => { const r = [...document.querySelectorAll('.term-pane .xterm-rows')].pop(); return !!r && r.textContent.replace(/\s+/g, ' ').includes(t); }, text, `"${text}" in the pane`, ms || STEP_MS).then(() => true, () => false);
  const type = async (text) => { await m.page.locator('.term-pane .xterm-screen').last().click(); await m.page.keyboard.type(text); await sleep(700); await m.page.keyboard.press('Enter'); };

  // ---- 2. the planted break, and a server left running ----
  await m.page.click('.tab[data-tab="terminals"]');
  await m.page.click('#newTermShell');
  ctx.check('2: a + Shell pane opened', await shows('PS '), await screen());
  await type(`cd '${work}'; codex ${CODEX_APPS_OFF_ARGS[0]} '${CODEX_APPS_OFF_ARGS[1]}'`);
  const asked = await shows(QUESTION);
  if (!asked) { await m.page.keyboard.press('F2'); await sleep(1500); } // Codex's warnings say why it runs without the server
  ctx.check('2: with the apps-off option alone, Codex stops at its question about the background server', asked, await screen());
  const pidFile = path.join(codexHome, 'app-server-daemon', 'daemon.pid');
  const pid = () => { try { return fs.readFileSync(pidFile, 'utf8'); } catch (e) { return `unreadable: ${oneLine(e)}`; } };
  const serverBefore = pid();

  // ---- 3 and 4. Mako's own Codex pane ----
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="codex"]');
  // The shell's pane, with the question on it, goes behind the new one.
  const up = await m.waitFor(([box, q]) => { const r = [...document.querySelectorAll('.term-pane .xterm-rows')].pop(); const t = r ? r.textContent.replace(/\s+/g, ' ') : ''; return t.includes(box) && !t.includes(q); }, [READY, QUESTION], 'Codex\'s input box in a new pane', STEP_MS).then(() => true, () => false);
  await sleep(4000); // the question comes a moment after the first drawing of the input box
  const now = await screen();
  if (!ctx.check('3: Codex waits for a prompt there and asks nothing', up && ready(now), now)) return; // never type a prompt into a question
  await type(TURN.prompt);
  ctx.check('4: the prompt is answered in the pane', await shows(TURN.answer), `${await screen()} | ${JSON.stringify(service.problems)}`);
  ctx.check('4: it reached the service once, from the agent\'s own folder', service.turns.length === 1 && same(service.turns[0] || '', work), JSON.stringify(service.turns));
  ctx.check('4: and the stand-in refused nothing', service.problems.length === 0, service.problems.join(' | '));

  // ---- 5. the server is as it was ----
  ctx.check('5: the background server was left as it was', !serverBefore.startsWith('unreadable') && pid() === serverBefore, `${serverBefore} | ${pid()}`);
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  if (!ctx.isWindows) ctx.check('the pane was started as Blue\'s is (Windows only: Windows PowerShell)', false, `this is ${process.platform}; everything above it ran`);
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-codex-pane: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const { failures } = verdict([await runScenario(scenario, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nreal Codex pane: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-codex-pane crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { readRequest, streamEvents, startService, codexEnv, codexConfig, appsFeature, ready, TURN, INSTALL, LOGIN_KEY };
