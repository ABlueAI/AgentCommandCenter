'use strict';
// S96, issue #756 (Blue, 2026-12-27: "S96 gap: build the wrapper"): A `claude` TYPED IN A PANE.
// Mako's own launch lines start Claude Code with only Mako's own MCP servers (connector-launch.js).
// The small program pane-bin/claude.cs does the same for a `claude` typed by hand in a pane, or run by
// a shell or a tool there: it finds the real Claude Code, the first one on PATH after its own folder,
// and starts it with `--strict-mcp-config`; when it can't, it says so and starts nothing.
//
// It is built here, on this PC, by the C# compiler that is part of Windows, the first time a pane
// starts after its source changed (about a second), into pane-bin/build/<source hash>/claude.exe.
//
// This module puts that folder first on the PATH of one pane's own environment copy. It changes no
// settings file and nothing in Mako's own environment. It helps an honest session, it is not a security
// boundary: only a `claude` found by that name through PATH goes through it. The apps pane and the
// Composer pane start Claude Code by its full path and have no shell, so they don't get it.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const helperPrograms = require('./helper-programs');

const WRAPPER_SOURCE = path.join(__dirname, 'pane-bin', 'claude.cs');
const BUILD_DIR = path.join(__dirname, 'pane-bin', 'build');
const EXE = 'claude.exe';

const refusal = (reason, detail) => ({ ok: false, reason, detail });
const codeOf = (error) => (error && error.code) || 'unknown error';
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What is in a build folder: 'none' (not there, or empty), 'ready', or 'changed' (anything else). */
function builtState(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (error) { if (error.code === 'ENOENT') return 'none'; throw error; }
  if (!names.length) return 'none';
  if (names.length !== 1 || names[0] !== EXE) return 'changed';
  const fd = fs.openSync(path.join(dir, EXE), 'r');
  try {
    const head = Buffer.alloc(2);
    fs.readSync(fd, head, 0, 2, 0);
    return head.toString('latin1') === 'MZ' ? 'ready' : 'changed';
  } finally { fs.closeSync(fd); }
}

/** Compile `source` into `dir`. Built beside it first, so a build that stops halfway is never used. */
function build({ source, dir, env, helpers }) {
  const compiler = helpers.resolve('csc');
  if (!compiler.ok) return refusal('claude-wrapper-not-built', `Windows' own C# compiler (.NET Framework 4): ${compiler.reason}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(dir), 'new-'));
  const temp = `${work}-temp`; // the compiler's own files, so they never end up beside the program
  try {
    fs.mkdirSync(temp);
    const made = helpers.spawnSync(compiler.exe, ['/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001', `/out:${path.join(work, EXE)}`, source],
      { cwd: work, env: { SystemRoot: env.SystemRoot, TEMP: temp, TMP: temp }, encoding: 'utf8', timeout: 30000, windowsHide: true });
    if (made.error || made.status !== 0) {
      const why = made.error ? codeOf(made.error) : String(made.stdout || made.stderr || '').trim().split(/\r?\n/)[0] || `exit code ${made.status}`;
      return refusal('claude-wrapper-not-built', `app/pane-bin/claude.cs could not be compiled: ${why}`);
    }
    const notThere = refusal('claude-wrapper-not-built', 'the C# compiler reported success, but claude.exe is not there or is not a program; antivirus may have removed it');
    for (let attempt = 1; ; attempt++) {
      try {
        if (fs.existsSync(work) && builtState(work) !== 'ready') return notThere;
        if (fs.existsSync(dir)) fs.rmdirSync(dir); // only ever an empty one: rmdir refuses the rest
        fs.renameSync(work, dir);
        return builtState(dir) === 'ready' ? { ok: true, dir } : notThere;
      } catch (error) {
        // Another Mako may have just built the same one; antivirus may hold a new program for a moment.
        let there = false;
        try { there = builtState(dir) === 'ready'; } catch { /* still held: tried again below */ }
        if (there) return { ok: true, dir };
        if (attempt === 10) return refusal('claude-wrapper-not-built', `the built claude.exe could not be put in place: ${codeOf(error)}`);
        pause(100);
      }
    }
  } finally {
    // A leftover new-... folder is never used, so failing to delete it must not refuse a good build.
    for (const left of [work, temp]) try { fs.rmSync(left, { recursive: true, force: true }); } catch { /* above */ }
  }
}

/** { ok: true, dir } when the wrapper is there, built now if needed; else { ok: false, reason, detail }. */
function checkClaudeWrapper({
  source = WRAPPER_SOURCE, buildDir = BUILD_DIR, delimiter = path.delimiter, platform = process.platform,
  env = process.env, helpers = helperPrograms,
} = {}) {
  // A PATH separator or a quote in Mako's own folder name would split the entry in two.
  if (buildDir.includes(delimiter) || buildDir.includes('"')) return refusal('claude-wrapper-folder-name', `Mako's folder name has a "${delimiter}" or a quote in it`);
  if (platform !== 'win32') return refusal('claude-wrapper-needs-windows', 'the claude wrapper is a Windows program');
  let text;
  try { text = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n'); } catch (error) {
    return refusal(codeOf(error) === 'ENOENT' ? 'claude-wrapper-missing' : 'claude-wrapper-unreadable', `app/pane-bin/claude.cs: ${codeOf(error)}; restore it from git`);
  }
  if (!text.trim()) return refusal('claude-wrapper-missing', 'app/pane-bin/claude.cs is empty; restore it from git');
  const dir = path.join(buildDir, crypto.createHash('sha256').update(text).digest('hex').slice(0, 16));
  try {
    const state = builtState(dir);
    if (state === 'ready') return { ok: true, dir };
    if (state === 'changed') return refusal('claude-wrapper-changed', `${dir} holds something other than the claude.exe Mako built. Delete that folder; Mako builds it again`);
    return build({ source, dir, env, helpers });
  } catch (error) {
    return refusal('claude-wrapper-unreadable', `${dir}: ${codeOf(error)}`);
  }
}

/**
 * A copy of `env` with `dir` first on its PATH, exactly once (a Mako started from a Mako pane already
 * has it). Every spelling of the name is kept and changed; an environment without one gets `PATH`.
 */
function withClaudeWrapper(env, dir, { delimiter = path.delimiter, windows = process.platform === 'win32' } = {}) {
  if (typeof dir !== 'string' || !dir) throw new Error('claude-wrapper-folder-missing');
  const same = (entry) => {
    const bare = entry.replace(/[\\/]+$/, '');
    return windows ? bare.toLowerCase() === dir.toLowerCase() : bare === dir;
  };
  const out = { ...env };
  const names = Object.keys(out).filter((name) => (windows ? name.toUpperCase() : name) === 'PATH');
  if (!names.length) return { ...out, PATH: dir };
  for (const name of names) {
    out[name] = [dir, ...String(out[name]).split(delimiter).filter((entry) => entry && !same(entry))].join(delimiter);
  }
  return out;
}

module.exports = { checkClaudeWrapper, withClaudeWrapper };
