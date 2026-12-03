'use strict';
// S35 mako-token: `mako-token launch claude [args]`, behind the interim launcher mako-claude.cmd.
// For a plain terminal that starts `claude` outside Mako: it builds the environment with the SAME
// builder a Mako agent pane uses (pty-env.js, App mode), so that terminal also gets no token, the gh
// shim first on PATH, an empty gh config folder, the credential helper and the bot identity.
// Only `claude` is launched, and only a real executable: on Windows `claude.exe`, never a `claude.cmd`
// (the app's process boundary, app/helper-programs.js, starts no shell and no verbatim command line,
// so a .cmd launcher has no safe way to start). With no `claude.exe` on PATH it falls back to the
// app's known install locations for Claude Code (the native installer's and npm's `claude.exe`).

const path = require('path');
const nodefs = require('fs');
const helpers = require('../helper-programs');
const cfg = require('./config');
const { buildPtyEnv } = require('../pty-env');

function resolveClaude({ env, binDir, exists = (p) => nodefs.existsSync(p), platform = process.platform, known }) {
  const win = platform === 'win32';
  const pathMod = win ? path.win32 : path.posix;
  const pathVar = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const skip = pathMod.resolve(binDir).toLowerCase();
  const dirs = String(pathVar ? env[pathVar] : '').split(win ? ';' : ':').filter(Boolean)
    .map((d) => d.replace(/^"|"$/g, ''))
    .filter((d) => pathMod.isAbsolute(d)) // a relative entry would resolve against the worktree
    .filter((d) => pathMod.resolve(d).toLowerCase() !== skip);
  for (const d of dirs) {
    const p = pathMod.join(d, win ? 'claude.exe' : 'claude');
    if (exists(p)) return p;
  }
  if (!win) return null;
  const found = (known || (() => helpers.createHelperPrograms({ platform: 'win32', env }).resolve('claude')))();
  return found && found.ok ? found.exe : null;
}

function launchClaude({ args, env, layout, config, spawn = helpers.spawnSync, exists, known, platform = process.platform, stderr = process.stderr }) {
  const say = (l) => stderr.write(`mako-claude: ${l}\n`);
  const base = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') base[k] = v;
  const childEnv = buildPtyEnv({
    baseEnv: base, fencedRole: false, videoScout: false, paneStatusEnv: {}, agentGit: true,
    agentApp: { config, binDir: layout.binDir, ghConfigDir: layout.ghEmptyDir },
  });
  const target = resolveClaude({ env: base, binDir: layout.binDir, exists, known, platform });
  if (!target) {
    say(platform === 'win32'
      ? 'claude.exe was not found on PATH or in the usual install folders (a claude.cmd is never started; install Claude Code with its native installer, or start claude inside a Mako pane)'
      : 'claude was not found on PATH');
    return 4;
  }
  let r;
  try { r = spawn(target, args, { env: childEnv, stdio: 'inherit' }); }
  catch (e) { say(`could not start claude (${(e && (e.code || e.message)) || 'start refused'})`); return 4; }
  if (r.error) { say(`could not start claude (${r.error.message})`); return 4; }
  return typeof r.status === 'number' ? r.status : 1;
}

module.exports = { launchClaude, resolveClaude };
