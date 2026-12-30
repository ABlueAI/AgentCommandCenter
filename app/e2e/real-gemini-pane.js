'use strict';
// Run: node app/e2e/real-gemini-pane.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts --omit=optional in app/e2e/real-gemini (the pinned Gemini CLI).
//
// S74 (b), a Gemini pane: opens a REAL Gemini CLI in a pane of the real Mako and pastes into it.
//   1. Agents > Gemini on an agent's card: the pane asks nothing and waits for a prompt, in the agent's
//      own folder;
//   2. a text with blank lines, a tab and a "!" at its start, pasted with Ctrl+V, with a right-click,
//      and once more with many lines, which Gemini shows folded: nothing is sent before Enter, and
//      Enter sends it once, letter for letter;
//   3. the planted break: with xterm's bracketed paste turned off for the pane, as Mako had it for
//      Gemini until this check, the same paste opens Gemini's shell mode, where Enter would run Blue's
//      text as a command. The run never presses that Enter. Were the shell mode not to open, step 2
//      would prove nothing, and the run fails to say so.
//
// Google's service is a stand-in on this machine (startService below): the CLI is given its address and
// a made-up key, so nothing is signed in, paid for or sent to Google. It listens on 127.0.0.1 only, on a
// free port, answers only requests that carry this run's key, and ends with the run.
//
// On Windows the pane starts exactly as Blue's does. Elsewhere a small shell script stands in for
// powershell.exe, and the run then FAILS, saying why. Not covered: a Gemini signed in with a Google
// account, the version on Blue's PCs, and a paste into Video Scout's pane, which runs a script instead.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
// Helper programs go through Mako's shared process boundary (helper-programs.test.js).
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-gemini');
/** What Mako's pane starts: "gemini", found first on PATH (geminiEnv). */
const COMMAND = path.join(INSTALL, 'node_modules', '.bin', process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
const LAUNCHER = path.join(INSTALL, 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js');
const STEP_MS = 45000;
const READY = 'Type your message';
const SHELL_MODE = 'shell mode enabled';
const ANSWER = 'Heron noted, made up.';
/**
 * What is pasted. Each part is one the plain paste got wrong: "!", an empty line, a tab. Gemini shows
 * five lines at most: of a longer paste (`more` lines added) only "[Pasted Text: 25 lines]".
 */
const lastLine = (way) => `last line, by ${way}`;
const pasted = (way, more = 0) => `! made-up note\n\n\tan indented line\n\n${Array.from({ length: more }, (_, i) => `made-up line ${i + 1}\n`).join('')}${lastLine(way)}`;
const MORE = 20;

/** The user's newest message in a request to the model: its last text part. Pure. */
function newestMessage(body) {
  const mine = (Array.isArray(body && body.contents) ? body.contents : []).filter((c) => c && c.role === 'user').pop();
  const texts = (mine && Array.isArray(mine.parts) ? mine.parts : []).map((p) => p && p.text).filter((t) => typeof t === 'string');
  return texts.length ? texts[texts.length - 1] : null;
}

const answer = (text) => ({
  candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 },
});

async function startService() {
  const key = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const turns = [];    // { text, whole } of each request for an answer, oldest first
  const problems = []; // requests refused, and the stand-in's own errors
  const other = [];    // what else was asked for, printed at the end: a newer version may ask more
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy()); // closing Mako ends the CLI mid-request; a missing answer fails its own check
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (code, status, message) => json(code, { error: { code, message, status } });
      if (req.headers['x-goog-api-key'] !== key) { problems.push('refused: not this run\'s key'); fail(403, 'PERMISSION_DENIED', 'not this run'); return; }
      const method = (/^\/v1beta\/models\/[\w.-]+:(\w+)(\?alt=sse)?$/.exec(req.url) || [])[1];
      if (req.method !== 'POST' || !method) { other.push(`${req.method} ${String(req.url).split('?')[0]}`); fail(404, 'NOT_FOUND', 'the stand-in has only models'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { problems.push('refused: not JSON'); fail(400, 'INVALID_ARGUMENT', 'not JSON'); return; }
      if (method === 'streamGenerateContent') {
        turns.push({ text: newestMessage(body), whole: JSON.stringify(body) });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify(answer(ANSWER))}\r\n\r\n`);
        return;
      }
      other.push(method);
      // The CLI's own small questions: how long a text is, and which model fits (it reads this JSON).
      if (method === 'countTokens') json(200, { totalTokens: 10 });
      else json(200, answer('{"reasoning":"made up","model_choice":"flash"}'));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.removeAllListeners('error');
  server.on('error', (e) => problems.push(`the stand-in's own error: ${oneLine(e)}`));
  return {
    key, turns, problems, other, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/**
 * The environment Mako is started with, and so its panes. Every Gemini or Google name and every proxy this
 * machine has is left out first: a builder's own key must never reach the pane or a real service. So are
 * the names that say "CI": with one, the CLI takes no typing at all, which Blue's PC never does to it.
 */
function geminiEnv(base, service, binDir, home) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(GEMINI|GOOGLE|GCLOUD|CLOUDSDK)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|CI|CONTINUOUS_INTEGRATION|GITHUB_ACTIONS)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, {
    PATH: [binDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter),
    GEMINI_CLI_HOME: home, GEMINI_API_KEY: service.key, GOOGLE_GEMINI_BASE_URL: service.url,
  });
}

/** The CLI's own settings: its first-run questions answered, no update of itself, no usage reports. */
const SETTINGS = Object.freeze({
  security: { auth: { selectedType: 'gemini-api-key' }, folderTrust: { enabled: false } },
  general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
  privacy: { usageStatisticsEnabled: false },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scenario = {
  id: 'real-gemini-pane',
  steps: [],
  rows: ['S74'],
  title: 'a real Gemini CLI opens in a pane, and a paste reaches it letter for letter',
  async run(ctx) {
    const { opts } = ctx;
    if (![LAUNCHER, COMMAND].every((f) => fs.existsSync(f))) throw new Error('the pinned Gemini CLI is not installed: run "npm ci --ignore-scripts --omit=optional" in app/e2e/real-gemini');
    const service = await startService();
    const before = { ...process.env };
    try {
      const env = geminiEnv(before, service, path.join(INSTALL, 'node_modules', '.bin'), ctx.paths.home);
      ctx.writeJson(path.join(ctx.paths.home, '.gemini', 'settings.json'), SETTINGS);
      // The harness starts Mako with this process's own environment.
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, env);
      let threw = true;
      try { await drive(ctx, service, env); threw = false; } finally {
        // Closing takes Mako from the harness, which then has no window to photograph.
        if (opts.artifactsDir && (threw || ctx.checks.some((c) => !c.ok))) {
          try { fs.mkdirSync(opts.artifactsDir, { recursive: true }); await ctx.screenshotAll(opts.artifactsDir); if (!fs.readdirSync(opts.artifactsDir).some((f) => f.startsWith(ctx.id))) throw new Error('the window gave none'); } catch (e) { process.stdout.write(`    (no picture of the failure: ${oneLine(e)})\n`); }
        }
        await ctx.closeAll();
      }
    } finally {
      process.stdout.write(`    the stand-in was also asked for: ${[...new Set(service.other)].join(', ') || 'nothing else'}\n`);
      if (service.problems.length) process.stdout.write(`    it refused, or failed at: ${[...new Set(service.problems)].join(' | ')}\n`);
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, before);
      await service.stop();
    }
  },
};

async function drive(ctx, service, env) {
  if (!ctx.isWindows) {
    // The pane's line ends with -Command and the program's name.
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n');
    fs.chmodSync(shim, 0o755);
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' });
  const work = ctx.agentWorktree(main, 'real-task');

  const pinned = ctx.readJson(path.join(INSTALL, 'package.json')).dependencies['@google/gemini-cli'];
  const version = helpers.execFileSync(process.execPath, [LAUNCHER, '--version'], { env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  ctx.check(`1: this is the pinned Gemini CLI, ${pinned}`, version === pinned, version);

  const m = await ctx.launch();
  // The checks read the pane's words from the page. With WebGL, xterm paints them on a canvas instead,
  // so the pane opened below gets none and Mako's own fallback draws them as text.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  const words = () => m.page.evaluate(() => { const r = document.querySelector('.term-pane .xterm-rows'); return r ? r.textContent.replace(/\s+/g, ' ') : 'no terminal'; });
  const screen = async () => (await words()).slice(-280); // a failed check prints 300 characters
  const shows = (text) => m.waitFor((t) => { const r = document.querySelector('.term-pane .xterm-rows'); return !!r && r.textContent.replace(/\s+/g, ' ').includes(t); }, text, `"${text}" in the pane`, STEP_MS).then(() => true, () => false);
  // The pane's whole text, the lines scrolled out of view included.
  const history = () => m.page.evaluate(() => { const b = [...terms.values()][0].term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)); }); // eslint-disable-line no-undef
  const answered = (lines, way) => { const text = lines.join('\n'); const at = text.lastIndexOf(lastLine(way)); return at >= 0 && text.lastIndexOf(ANSWER) > at; };
  const until = async (test, ms) => { for (const end = Date.now() + ms; Date.now() < end;) if (await test()) return true; else await sleep(200); return test(); };
  const copy = (text) => m.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);

  // ---- 1. Mako's own Gemini pane ----
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="gemini"]');
  const up = await shows(READY);
  if (!ctx.check('1: Gemini waits for a prompt in its pane and asks nothing', up, await screen())) return; // never paste into a question
  await sleep(1500); // the input box is drawn a moment before it reads keys

  // ---- 2. three pastes, the last with many lines ----
  const pane = m.page.locator('.term-pane .xterm-screen').last();
  const ways = [
    ['Ctrl+V', 0, async () => { await pane.click(); await m.page.keyboard.press('Control+V'); }],
    ['right-click', 0, () => pane.click({ button: 'right' })],
    ['Ctrl+V, many lines', MORE, () => m.page.keyboard.press('Control+V')],
  ];
  for (const [i, [way, more, paste]] of ways.entries()) {
    const text = pasted(way, more);
    await copy(text);
    await paste();
    const arrived = await shows(more ? `[Pasted Text: ${text.split('\n').length} lines]` : lastLine(way));
    await sleep(1500); // a line sent by itself would be with the service by now
    const shell = (await words()).includes(SHELL_MODE);
    ctx.check(`2: ${way}: the text waits in Gemini's box, and nothing was sent yet`, arrived && !shell && service.turns.length === i, `${service.turns.length} sent; ${await screen()}`);
    if (shell) return; // Enter would run the text as a command
    await m.page.keyboard.press('Enter');
    await until(() => service.turns.length > i, STEP_MS);
    await sleep(1500);
    const sent = service.turns.slice(i).map((t) => t.text);
    ctx.check(`2: ${way}: Enter sends it once, letter for letter`, sent.length === 1 && sent[0] === text, JSON.stringify(sent));
    if (sent.length !== 1) return; // the next paste's count starts from this one
    const shown = await until(async () => answered(await history(), way), STEP_MS);
    ctx.check(`2: ${way}: its answer is in the pane, below the text`, shown, await screen());
    process.stdout.write(`    (${way}: the answer is ${(await words()).includes(ANSWER) ? 'on' : 'NOT on'} the part of the pane in view)\n`);
    if (!shown) process.stdout.write(`    the whole pane:\n${(await history()).map((l) => `      | ${l.trimEnd()}\n`).join('')}`);
  }
  ctx.check('2: Gemini works in the agent\'s own folder', service.turns[0].whole.toLowerCase().includes(path.basename(work).toLowerCase()), path.basename(work));
  ctx.check('2: and the stand-in refused nothing', service.problems.length === 0, service.problems.join(' | '));

  // ---- 3. the planted break: what Mako did before ----
  const planted = await m.page.evaluate(() => { const [t] = [...terms.values()]; t.term.options.ignoreBracketedPasteMode = true; return terms.size; }); // eslint-disable-line no-undef
  await copy(pasted('the old way'));
  await pane.click();
  await m.page.keyboard.press('Control+V');
  const opened = await shows(SHELL_MODE);
  ctx.check('3: planted: without bracketed paste, the same text opens Gemini\'s shell mode', planted === 1 && opened, await screen());
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  if (!ctx.isWindows) ctx.check('the pane was started as Blue\'s is (Windows only: Windows PowerShell)', false, `this is ${process.platform}; everything above it ran`);
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-gemini-pane: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const { failures } = verdict([await runScenario(scenario, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nreal Gemini pane: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-gemini-pane crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { newestMessage, startService, geminiEnv, pasted, MORE, ANSWER, INSTALL, SETTINGS };
