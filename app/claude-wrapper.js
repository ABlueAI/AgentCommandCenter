'use strict';
// S96, issue #756 (Blue, 2026-12-27: "S96 gap: build the wrapper"): A `claude` TYPED IN A PANE.
// Mako's own launch lines start Claude Code with only Mako's own MCP servers (connector-launch.js).
// The three small scripts in app/pane-bin do the same for a `claude` typed by hand in a pane, or run
// by an agent's own shell there: claude.ps1 (PowerShell), claude.cmd (cmd.exe) and claude (Git Bash).
// Each finds the real Claude Code, the first one on PATH after its own folder, and starts it with
// `--strict-mcp-config`; when it can't, it says so and starts nothing.
//
// This module puts that folder first on the PATH of one pane's own environment copy. It changes no
// settings file and nothing in Mako's own environment. It helps an honest session, it is not a security
// boundary: only a `claude` found by that name through PATH goes through it. The apps pane and the Composer pane start
// Claude Code by its full path and have no shell, so they don't get it.

const fs = require('node:fs');
const path = require('node:path');

const WRAPPER_DIR = path.join(__dirname, 'pane-bin');
const WRAPPER_FILES = Object.freeze(['claude', 'claude.cmd', 'claude.ps1']);

/** { ok: true, dir } when every wrapper script is there, else { ok: false, reason, detail }. */
function checkClaudeWrapper({ dir = WRAPPER_DIR, statSync = fs.statSync, delimiter = path.delimiter } = {}) {
  // A PATH separator or a quote in Mako's own folder name would split the entry in two.
  if (dir.includes(delimiter) || dir.includes('"')) return { ok: false, reason: 'claude-wrapper-folder-name', detail: `Mako's folder name has a "${delimiter}" or a quote in it` };
  for (const name of WRAPPER_FILES) {
    try {
      const stat = statSync(path.join(dir, name));
      if (!stat.isFile() || stat.size === 0) return { ok: false, reason: 'claude-wrapper-missing', detail: `app/pane-bin/${name} is empty or not a file; restore it from git` };
    } catch (error) {
      const code = (error && error.code) || 'unknown error';
      return { ok: false, reason: code === 'ENOENT' ? 'claude-wrapper-missing' : 'claude-wrapper-unreadable', detail: `app/pane-bin/${name}: ${code}; restore it from git` };
    }
  }
  return { ok: true, dir };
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

module.exports = { WRAPPER_DIR, WRAPPER_FILES, checkClaudeWrapper, withClaudeWrapper };
