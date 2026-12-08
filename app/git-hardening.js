'use strict';
// Issue #366: git runs that Mako's main process makes in a folder an agent can write to (today the
// Reviewer's review diff). Such a folder's repository config and attributes are agent-writable, and
// git starts programs they name: a filter's clean or process command, a diff driver's textconv or
// command, diff.external, a core.fsmonitor command, and hooks (post-index-change runs when git
// refreshes the index). Started from main, such a program would run outside the agent's own pane,
// with main's environment. So every such run:
//
// - gets a minimal environment (gitEnv): only what git needs to find itself, the user's global
//   config and a temp folder; no token or key from main's environment, no GIT_* variable that could
//   point git elsewhere, and no system config. GIT_OPTIONAL_LOCKS=0 stops git writing the index on
//   a read, GIT_TERMINAL_PROMPT=0 stops any prompt, GIT_NO_LAZY_FETCH=1 (git 2.45 and later) stops
//   a partial clone fetching missing objects;
// - carries config of the "command" scope, which outranks the repository's own (git-config(1),
//   GIT_CONFIG_COUNT, git 2.31 and later): core.fsmonitor=false, core.hooksPath set to the null
//   device (no hook can exist under it), protocol.allow=never (no transport, so no ssh command or
//   credential helper), and an empty command for every filter and diff driver the repository's
//   config names (configOverrides, from `git config --list --name-only -z` run the same way just
//   before). The keys travel in the environment, not as `-c key=value`, so a driver name holding
//   "=" or "." can't split the key;
// - the diff itself also passes --no-ext-diff, --no-textconv and --ignore-submodules=dirty (a
//   submodule's work tree isn't read, so git starts no second git there with that submodule's
//   own config).
//
// What is left (builder's reading, not verified): a driver added to the repository config between
// the config listing and the diff (a few milliseconds) isn't overridden; closing that needs git to
// ignore repository config altogether, which it has no switch for.

const os = require('node:os');

// Matched case-insensitively: Windows spells them Path, SystemRoot, ...
const ENV_KEEP = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME']);

const BASE_CONFIG = Object.freeze([
  Object.freeze(['core.fsmonitor', 'false']),
  Object.freeze(['core.hooksPath', os.devNull]),
  Object.freeze(['protocol.allow', 'never']),
]);

const CONFIG_LIST_ARGS = Object.freeze(['config', '--list', '--name-only', '-z']);
const DIFF_SAFETY_ARGS = Object.freeze(['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty']);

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

// The overrides for every program-naming key in a `git config --list --name-only -z` listing:
// [name, value] pairs, the name exactly as git listed it. Throws on a listing that isn't a string,
// so a caller can't mistake a failed read for "nothing to override".
function configOverrides(listing) {
  if (typeof listing !== 'string') throw new TypeError('git config listing must be a string');
  const out = [];
  const seen = new Set();
  const add = (name, value) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push([name, value]);
  };
  for (const entry of listing.split('\0')) {
    // With --name-only each entry is the name alone; without it, the value follows a newline.
    const name = entry.split('\n')[0];
    if (!name) continue;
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
    }
  }
  return out;
}

// main's environment cut down to what git needs, plus the base config above.
function gitEnv(env) {
  return withConfig(baseEnv(env), []);
}

function baseEnv(env) {
  const out = {};
  for (const k of Object.keys(env || {})) if (ENV_KEEP.has(k.toUpperCase())) out[k] = env[k];
  out.GIT_CONFIG_NOSYSTEM = '1';
  out.GIT_TERMINAL_PROMPT = '0';
  out.GIT_OPTIONAL_LOCKS = '0';
  out.GIT_NO_LAZY_FETCH = '1';
  return out;
}

// gitEnv plus the given overrides, as GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n.
function withConfig(env, overrides) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i.test(k)) delete out[k];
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
  configOverrides,
  gitEnv,
  worktreeGitEnv,
};
