'use strict';
// S80: the parts the replay's real planner and grader share (planner-claude.js, grader-codex.js;
// docs/COMPOSER-REPLAY.md "The real planner and grader").
//
// Each wrapper is a command a private test set names as its planner or grader. The replay
// (replay.js) starts it through the app's process boundary, writes one JSON object to its stdin and
// reads one JSON object from its stdout. The wrapper then starts Claude Code or Codex itself, here
// through the same boundary (helper-programs.js: an absolute .exe path, never a shell, never a name
// looked up on PATH), with an allowlisted environment that carries no API key, so a run stays on
// Blue's plans (AGENTS.md: "No API credits, ever").
//
// What a wrapper never does: write into this repository or a vault (its run log must sit outside
// both, like a private report), pass a planner's or grader's text on as an instruction, or retry.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const helperPrograms = require('../../helper-programs');
const { copyAllowedWindowsEnv } = require('../../pty-env');
const { sliceWhole } = require('../../slice-whole');
const replayCli = require('./replay-cli');

const STDIN_MAX_BYTES = 1024 * 1024;
const CHILD_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const STDERR_KEPT_CHARS = 16 * 1024;

// The names a model CLI needs to find its own sign-in, its config folder and Windows itself. No
// ANTHROPIC_* or OPENAI_* name is on it, so neither CLI can fall back to an API key, and no
// CLAUDE_CODE_* name from the session that started the replay leaks into the child.
const CHILD_ENV_NAMES = Object.freeze([
  'PATH', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData', 'HOME', 'LANG', 'TEMP', 'TMP', 'CODEX_HOME',
]);

class WrapperError extends Error {}
// A bad argument or path in the test set's command: exit 2, as replay-cli.js uses for a usage error.
class UsageError extends WrapperError {}

function childEnv(base, extra = {}) {
  return { ...copyAllowedWindowsEnv(base, CHILD_ENV_NAMES), ...extra };
}

// Strict flags: every flag takes one value, appears once (except the ones named repeatable), and an
// unknown flag is refused rather than ignored, so a typo in a test set can't drop a check. No value
// may start with "-": a prefix goes in front of the wrapper's own arguments, so a flag there would
// add to the lock-down or replace part of it.
function parseFlags(argv, spec) {
  const out = {};
  for (const [name, s] of Object.entries(spec)) if (s.repeat) out[name] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const name = typeof flag === 'string' && flag.startsWith('--') ? flag.slice(2) : null;
    const s = name !== null && Object.hasOwn(spec, name) ? spec[name] : null;
    if (!s) throw new UsageError(`unknown argument: ${sliceWhole(String(flag), 80)}`);
    const value = argv[i + 1];
    if (typeof value !== 'string' || value === '' || value.startsWith('-')) throw new UsageError(`${flag} needs a value, and one that doesn't start with "-"`);
    i++;
    if (s.repeat) { out[name].push(value); continue; }
    if (Object.hasOwn(out, name)) throw new UsageError(`${flag} given twice`);
    out[name] = value;
  }
  for (const [name, s] of Object.entries(spec)) {
    if (s.required && !Object.hasOwn(out, name)) throw new UsageError(`--${name} is required`);
  }
  return out;
}

function absoluteDir(value, flag) {
  if (!path.isAbsolute(value)) throw new UsageError(`${flag} must be an absolute path`);
  let st;
  try { st = fs.statSync(value); } catch (e) { throw new UsageError(`${flag} is not readable: ${value} (${e.code || e.message})`); }
  if (!st.isDirectory()) throw new UsageError(`${flag} is not a folder: ${value}`);
  return path.resolve(value);
}

// A run log holds a model's answers on Blue's private tasks, so it must sit where the private report
// may: outside this public repository and outside any Obsidian vault (replay-cli.js's guard).
function privateLogDir(value, repoRoot = replayCli.REPO_ROOT) {
  if (!path.isAbsolute(value)) throw new UsageError('--log-dir must be an absolute path');
  const dir = path.resolve(value);
  let inside;
  let vault;
  try {
    inside = replayCli.isInside(dir, repoRoot);
    vault = replayCli.vaultRoot(dir);
  } catch (e) {
    throw new UsageError(`--log-dir can't be checked: ${e.message}`);
  }
  if (inside) throw new UsageError(`--log-dir must be outside the repository (${repoRoot})`);
  if (vault) throw new UsageError(`--log-dir must be outside the Obsidian vault (${vault})`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeLog(dir, stem, record) {
  if (!dir) return null;
  const safe = sliceWhole(String(stem).replace(/[^a-z0-9_-]/gi, '_'), 80);
  const file = path.join(dir, `${safe}-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return file;
}

function readStdinJson(stream = process.stdin, maxBytes = STDIN_MAX_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    stream.on('data', (b) => {
      bytes += b.length;
      if (bytes > maxBytes) { reject(new WrapperError(`input larger than ${maxBytes} bytes`)); stream.destroy(); return; }
      chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b));
    });
    stream.on('error', (e) => reject(new WrapperError(`input not readable: ${e.message}`)));
    stream.on('end', () => {
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch (e) { reject(new WrapperError(`input is not JSON (${sliceWhole(e.message, 120)})`)); return; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) { reject(new WrapperError('input is not one JSON object')); return; }
      resolve(data);
    });
  });
}

// Starts one model CLI and collects its stdout. `prefix` comes first in its arguments: the tests
// name node.exe as the program and a fake CLI script as the prefix; a real test set leaves it empty.
// No timeout here: the replay times the wrapper and ends its whole process tree.
function runChild({ file, prefix = [], args, cwd, env, stdin = '', spawn = helperPrograms.spawn }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, [...prefix, ...args], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      const why = e.code === 'helper-path-invalid' ? 'the program must be an absolute path (an .exe on Windows)' : e.message;
      resolve({ ok: false, reason: `could not start ${path.basename(String(file))}: ${why}` });
      return;
    }
    const out = [];
    let outBytes = 0;
    let errTail = '';
    let errHead = ''; // warnings come first, so the tail alone can lose them
    let overflow = false;
    let settled = false;
    const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
    child.stdout.on('data', (b) => {
      outBytes += b.length;
      if (outBytes > CHILD_OUTPUT_MAX_BYTES) {
        overflow = true;
        try { child.kill(); } catch { /* already gone */ }
        return;
      }
      out.push(b);
    });
    child.stderr.on('data', (b) => {
      const text = b.toString('utf8');
      errTail = (errTail + text).slice(-800);
      if (errHead.length < STDERR_KEPT_CHARS) errHead = sliceWhole(errHead + text, STDERR_KEPT_CHARS);
    });
    child.on('error', (e) => finish({ ok: false, reason: `could not run ${path.basename(String(file))}: ${e.message}` }));
    child.on('close', (code, signal) => {
      if (overflow) return finish({ ok: false, reason: `output larger than ${CHILD_OUTPUT_MAX_BYTES} bytes` });
      const stdout = Buffer.concat(out).toString('utf8');
      if (code !== 0) {
        const tail = errTail.trim().split(/\r?\n/).filter(Boolean).pop() || '';
        return finish({ ok: false, reason: `exit ${code === null ? `signal ${signal}` : code}${tail ? `: ${sliceWhole(tail, 300)}` : ''}`, stdout });
      }
      finish({ ok: true, stdout, stderr: errHead, stderrTail: errTail });
    });
    child.stdin.on('error', () => { /* judged by the exit code */ });
    child.stdin.end(stdin);
  });
}

// `parent` defaults to the system temp folder. The planner passes its private log folder instead:
// a wrapper ended by force (the replay's timeout, or a stopped run) can't remove its folder, and a
// copy of the role prompt left behind should stay in the private folder.
function tempDir(prefix, parent = os.tmpdir()) {
  return fs.mkdtempSync(path.join(parent, prefix));
}

function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); }
  // Said, not thrown: the run's answer stands, but a folder that may hold the role prompt is left.
  catch (e) { process.stderr.write(`could not remove the temporary folder ${dir} (${e.code || e.message}); delete it by hand\n`); }
}

// The wrapper's main: one JSON object out on success (exit 0); the reason on stderr and exit 1 on
// a failure the replay should record as a planner or grader failure; exit 2 on bad arguments.
async function runMain(name, fn, argv = process.argv.slice(2), io = process) {
  try {
    const answer = await fn(argv);
    io.stdout.write(JSON.stringify(answer));
    return 0;
  } catch (e) {
    io.stderr.write(`${name}: ${e instanceof WrapperError ? e.message : (e && e.stack) || e}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

module.exports = {
  STDIN_MAX_BYTES, CHILD_OUTPUT_MAX_BYTES, CHILD_ENV_NAMES,
  WrapperError, UsageError, childEnv, parseFlags, absoluteDir, privateLogDir, writeLog, readStdinJson, runChild,
  tempDir, removeDir, runMain,
};
