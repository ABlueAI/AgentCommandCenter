'use strict';
// Issue #366 (security, MEDIUM): hardening for the git runs Mako's main process makes in a
// folder an agent can write to (the Reviewer's review diff and the agents' branch status,
// app/branch-status.js). Every such run:
//
// - gets a minimal environment (gitEnv): only what git needs to find itself, the user's and the
//   system's config and a temp folder; no token or key from main's environment and no inherited
//   GIT_* variable. GIT_OPTIONAL_LOCKS=0 (no index write on a read), GIT_TERMINAL_PROMPT=0 (no
//   prompt), GIT_NO_LAZY_FETCH=1 (git 2.45 and later) and GIT_ALLOW_PROTOCOL=none (no transport,
//   overriding every protocol.* setting). The system config stays on purpose: it holds Git for
//   Windows' line-ending default (core.autocrlf), so the diff matches what the agent's git sees;
// - carries config of the "command" scope, which outranks every config file (git-config(1),
//   GIT_CONFIG_COUNT, git 2.31 and later): the base settings below, and, for every name that
//   `git config --list --name-only --show-scope -z` lists (all scopes, includes followed), an empty command for
//   each filter and diff driver, filter.<x>.required=false, protocol.<x>.allow=never and
//   hook.<x>.enabled=false (configOverrides). The keys travel in the environment, not as
//   `-c key=value`, so a name holding "=" or "." stays whole. The listing must show the base
//   settings back at command scope (commandScopeApplied), or the caller refuses: a git older than
//   2.31 ignores them silently (and one older than 2.26 fails the listing, so it is refused too);
// - for the diff, also --no-ext-diff, --no-textconv, --ignore-submodules=dirty and --submodule=short.
//
// - is checked once more afterwards (issue #809): the caller lists the config again after its git
//   runs and refuses their result when that listing names a program-naming key the first one didn't
//   (configAddedSince), since the overrides cover only the names listed before the run.
//
// Its remaining limits are in Blue's private notes on #366 and #809 (AGENTS.md hard rule 6).

const os = require('node:os');

// Matched case-insensitively: Windows spells them Path, SystemRoot, ...
const ENV_KEEP = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL',
  'XDG_CONFIG_HOME']);

const BASE_CONFIG = Object.freeze([
  Object.freeze(['core.fsmonitor', 'false']),
  Object.freeze(['core.hooksPath', os.devNull]),
  Object.freeze(['protocol.allow', 'never']),
  Object.freeze(['diff.submodule', 'short']),
]);

const CONFIG_LIST_ARGS = Object.freeze(['config', '--list', '--name-only', '--show-scope', '-z']);
const DIFF_SAFETY_ARGS = Object.freeze(['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty',
  '--submodule=short']);

// A config name is section[.subsection].key: the section and key have no dots and are
// case-insensitive; the subsection (between the first and last dot) may hold anything but a newline
// or NUL and keeps its case.
function splitConfigName(name) {
  const first = name.indexOf('.');
  const last = name.lastIndexOf('.');
  if (first <= 0 || last === name.length - 1) return null;
  return {
    section: name.slice(0, first).toLowerCase(),
    subsection: first === last ? null : name.slice(first + 1, last),
    key: name.slice(last + 1).toLowerCase(),
  };
}

// The entries of a `git config --list --name-only --show-scope -z` listing: each is a scope and a
// name, each ended by NUL. Throws on a listing that isn't a string or doesn't pair up, so a caller
// can't mistake a failed read for "nothing to override".
function listedEntries(listing) {
  if (typeof listing !== 'string') throw new TypeError('git config listing must be a string');
  const fields = listing.split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) throw new TypeError('git config listing is not scope and name pairs');
  const out = [];
  for (let i = 0; i < fields.length; i += 2) {
    // With --name-only the entry is the name alone; without it, the value follows a newline.
    out.push({ scope: fields[i], name: fields[i + 1].split('\n')[0] });
  }
  return out;
}

// True when the listing (made with gitEnv's environment) shows every base key at command scope, so
// this git read the command-scope config. Git lists section and key in lower case.
function commandScopeApplied(listing) {
  const names = new Set(listedEntries(listing).filter((e) => e.scope === 'command').map((e) => e.name.toLowerCase()));
  return BASE_CONFIG.every(([name]) => names.has(name.toLowerCase()));
}

// The overrides for every program-naming key in a listing: [name, value] pairs, the name exactly as
// git listed it.
function configOverrides(listing) {
  const out = [];
  const seen = new Set();
  const add = (name, value) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push([name, value]);
  };
  for (const { name } of listedEntries(listing)) {
    const parts = splitConfigName(name);
    if (!parts) continue;
    const { section, subsection, key } = parts;
    if (section === 'filter' && subsection !== null) {
      if (key === 'clean' || key === 'smudge' || key === 'process') add(name, '');
      else if (key === 'required') add(name, 'false');
    } else if (section === 'diff') {
      if (subsection !== null && (key === 'textconv' || key === 'command')) add(name, '');
      else if (subsection === null && key === 'external') add(name, '');
    } else if (section === 'core' && subsection === null && key === 'fsmonitor') {
      add(name, 'false');
    } else if (section === 'protocol' && subsection !== null && key === 'allow') {
      add(name, 'never');
    } else if (section === 'hook' && subsection !== null) {
      add(`hook.${subsection}.enabled`, 'false');
    }
  }
  return out;
}

// Issue #809: the config can change between the listing and the git run it hardens. After the run,
// the caller lists the config again (with gitEnv's environment, as before): this returns null when
// the second listing still shows the base keys at command scope and every override it calls for was
// already in the first listing's, or else the reason the run's result is refused. Throws, as
// listedEntries does, on a listing that isn't scope and name pairs, and on one that shows git ignored
// its command-scope config: both are a failed check, not a change.
function configAddedSince(before, after) {
  if (!commandScopeApplied(after)) throw new Error('git ignored its command-line config on the second listing');
  const had = new Set(configOverrides(before).map(([name]) => name));
  const added = configOverrides(after).map(([name]) => name).filter((name) => !had.has(name));
  if (!added.length) return null;
  return `the folder's git config changed during the run (${added.length} new program setting${added.length === 1 ? '' : 's'})`;
}

// main's environment cut down to what git needs, plus the base config above.
function gitEnv(env) {
  return withConfig(baseEnv(env), []);
}

function baseEnv(env) {
  const out = {};
  for (const k of Object.keys(env || {})) if (ENV_KEEP.has(k.toUpperCase())) out[k] = env[k];
  out.GIT_ALLOW_PROTOCOL = 'none';
  out.GIT_TERMINAL_PROMPT = '0';
  out.GIT_OPTIONAL_LOCKS = '0';
  out.GIT_NO_LAZY_FETCH = '1';
  return out;
}

// The environment plus the base config and the given overrides, as GIT_CONFIG_COUNT /
// GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n.
function withConfig(env, overrides) {
  const out = { ...env };
  const pairs = [...BASE_CONFIG, ...overrides];
  pairs.forEach(([name, value], i) => {
    out[`GIT_CONFIG_KEY_${i}`] = name;
    out[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  out.GIT_CONFIG_COUNT = String(pairs.length);
  return out;
}

// The environment for git runs in a worktree whose config listing is `listing`.
function worktreeGitEnv(env, listing) {
  return withConfig(baseEnv(env), configOverrides(listing));
}

module.exports = {
  BASE_CONFIG,
  CONFIG_LIST_ARGS,
  DIFF_SAFETY_ARGS,
  commandScopeApplied,
  configAddedSince,
  configOverrides,
  gitEnv,
  worktreeGitEnv,
};
