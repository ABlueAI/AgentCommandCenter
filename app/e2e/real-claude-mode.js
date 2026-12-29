'use strict';
// Run: node app/e2e/real-claude-mode.js [--artifacts <dir>] [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74, for issue #1154: a pane started at High really reaches auto mode. Mako reads a REAL Claude
// Code's screen in a pane of the real Mako and presses Shift+Tab (renderer/permission-mode-switch.js);
// that module's own test runs on recorded screens, so it can't see Claude Code draw something else.
// It did: on GitHub's Windows machines the input box starts with ">" and not "❯", and Mako waited its
// two minutes and gave up. The run fails unless the pane shows auto mode and Mako says it got there.
//
// Nothing is signed in, paid for or sent to Anthropic, and no prompt is typed: Claude Code gets a
// made-up login and an address on this machine whose stand-in answers every request "not found".
//
// On Windows the pane starts exactly as Blue's does. Elsewhere a stand-in powershell.exe starts Claude
// Code itself, without Mako's subprocess scrub (on Linux it needs a program this machine may not
// have), and with a terminal name for which Claude Code draws ">" there too.
// Not covered: a signed-in Claude Code, a dialog that opens while Mako is pressing, and the Claude Code
// version on Blue's PCs, which updates itself.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const INSTALL = path.join(__dirname, 'real-claude');
// Longer than the 120 s Mako itself waits for the input box, so its own reason is what fails the run.
const SWITCH_MS = 140000;
const TAG = '.term-pane .auth-tag.auth-high';

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

/**
 * The environment Mako is started with, and so its panes: this machine's own, without any Claude or
 * Anthropic name, proxy, or name that says it holds a key; then the made-up login and address. Pure.
 */
function claudeEnv(base, url, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE)|^(PATH|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$|^AWS_|TOKEN|SECRET|PASS(WORD|WD)?$|PASSWORD|CREDENTIAL|_?KEY$|_PAT$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, {
    PATH: [programDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter),
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_AUTH_TOKEN: 'made-up-login',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_RETRIES: '0',
    DISABLE_AUTOUPDATER: '1',
  });
}

/** Claude Code's first-run questions, answered: Mako rightly presses nothing while one shows. */
function firstRunAnswers(folder) {
  const projects = {};
  for (const f of [folder, fs.realpathSync.native(folder)]) for (const p of [f, f.replace(/\\/g, '/')]) projects[p] = { hasTrustDialogAccepted: true };
  return { hasCompletedOnboarding: true, theme: 'dark', projects };
}

const SCENARIO = {
  id: 'real-claude-mode',
  steps: [],
  rows: ['S74'],
  title: 'a pane started at High reaches auto mode in a real Claude Code',
  async run(ctx) {
    const program = claudeProgram();
    const prompts = [], asked = [];
    const server = http.createServer((req, res) => {
      const url = String(req.url).split('?')[0];
      asked.push(`${req.method} ${url}`);
      if (req.method === 'POST') prompts.push(url);
      req.resume();
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"not_found_error","message":"made up"}}');
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const before = { ...process.env };
    const setEnv = (env) => { for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env, env); };
    try {
      // The harness starts Mako with this process's own environment.
      setEnv(claudeEnv(before, `http://127.0.0.1:${server.address().port}`, path.dirname(program)));
      await drive(ctx, program);
      process.stdout.write(`    (Claude Code asked the stand-in for: ${[...new Set(asked)].join(', ') || 'nothing'})\n`);
      ctx.check('Mako typed nothing that Claude Code sent on as a prompt', !prompts.includes('/v1/messages'), prompts.join(', '));
    } finally {
      setEnv(before);
      server.close();
      server.closeAllConnections();
    }
  },
};

async function drive(ctx, program) {
  if (!ctx.isWindows) {
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, `#!/bin/sh\nunset CLAUDE_CODE_SUBPROCESS_ENV_SCRUB\nTERM=linux exec "${program}" --permission-mode default\n`);
    fs.chmodSync(shim, 0o755);
  }
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'high' });
  ctx.writeJson(path.join(ctx.paths.home, '.claude.json'), firstRunAnswers(ctx.agentWorktree(main, 'real-task')));
  const m = await ctx.launch();
  // The checks read the pane's words from the page: with WebGL, xterm paints them on a canvas instead.
  await m.page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) { return kind === 'webgl2' ? null : real.call(this, kind, ...rest); };
  });
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  await m.page.click('.tab[data-tab="terminals"]');
  const tag = () => m.page.evaluate((sel) => { const t = document.querySelector(sel); return t ? `${t.textContent}: ${t.getAttribute('title')}` : 'no High tag'; }, TAG);
  const rows = () => m.page.evaluate(() => Array.from(document.querySelectorAll('.xterm-rows > div'), (r) => r.textContent.replace(/\u00a0/g, ' ').trimEnd()).filter(Boolean));

  const ended = await m.waitFor((sel) => {
    const t = document.querySelector(sel);
    return !!t && /Mako switched it|could NOT/.test(t.getAttribute('title') || '');
  }, TAG, 'the end of the switch', SWITCH_MS).then(() => null, (e) => oneLine(e));
  const title = await tag();
  const screen = await rows();
  ctx.check('Mako says it switched the pane to auto mode', ended === null && /^High: .*Mako switched it to auto mode/.test(title), [title, ended].filter(Boolean).join(' | '));
  ctx.check('and Claude Code shows auto mode on', screen.some((l) => /auto mode on/.test(l)), screen.slice(-5).join(' / '));
  const said = (await m.log()).split(/\r?\n/).filter((l) => /\] \[authority\] Mako /.test(l));
  ctx.check('and Logs says so once', said.length === 1 && /\[authority\] Mako switched the pane to auto mode \(\d Shift\+Tab press/.test(said[0]), said.join(' / ') || 'nothing');
  // Printed, not checked: which mark this version draws here is Claude Code's choice.
  const box = screen.find((l) => /^\s*[❯>](\s|$)/.test(l));
  const mark = box ? box.trim()[0] : null;
  process.stdout.write(`    (the input box starts with ${mark ? JSON.stringify(mark) : 'neither mark'})\n`);
  if (mark !== '>') process.stdout.write('::warning::real-claude-mode: the input box was not drawn with ">", so this run did not try issue #1154\n');
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`real-claude-mode: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const { failures } = verdict([await runScenario(SCENARIO, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nreal Claude Code auto mode: ${failures.length ? 'FAIL' : 'PASS'}\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`real-claude-mode crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { claudeEnv, INSTALL };
