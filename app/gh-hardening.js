'use strict';
// Issue #731 (security, LOW): the GitHub CLI run that reads PR data for the agent list (S73) gets
// the same treatment app/git-hardening.js gives Mako's git runs, and is pinned to one repository:
//
// - pinnedRepo: the repository is named on the command line as github.com/OWNER/NAME, read from the
//   repo's origin, so gh never works out the repository (or the host) from a folder's git remotes
//   or from GH_REPO / GH_HOST. An origin that is not a plain github.com repository is refused.
// - ghEnv: git-hardening's minimal environment (the git config gh might read is overridden at
//   command scope, and no GIT_* variable from main comes through), plus only what gh needs to sign
//   in and reach GitHub: its token variables, its config folder and the proxy and certificate
//   settings. Prompts, update checks, colour and the spinner are off. No GH_HOST (with it set, gh
//   skips its own sign-in check), GH_REPO, GH_ENTERPRISE_TOKEN, GH_DEBUG, pager, editor or browser
//   from main's environment: the host is pinned in --repo.
// - prListCwd: gh runs in the system temp folder, not in the agent's repository. Agents run as the
//   same Windows user and can still write there, so the folder is not the protection: --repo and the
//   hardened environment above are what guard any git that gh runs.
//
// With no sign-in gh fails as before, and the caller's no-gh path runs (Blue's PC has no gh sign-in
// on purpose).

const os = require('node:os');
const gitHardening = require('./git-hardening');

// Matched case-insensitively (Windows spells environment names in any case; proxies come in both).
const GH_ENV_KEEP = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR', 'HTTPS_PROXY', 'HTTP_PROXY',
  'NO_PROXY', 'ALL_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'DBUS_SESSION_BUS_ADDRESS']);

const GH_SETTINGS = Object.freeze({
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  GH_SPINNER_DISABLED: '1',
  NO_COLOR: '1',
});

// GitHub's own limits: an owner is 1 to 39 letters, digits and single hyphens; a repository name is
// letters, digits, ".", "_" and "-", never "." or "..".
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

// "github.com/OWNER/NAME" for an origin that names a github.com repository (https, scp-style ssh or
// ssh://), or null. A URL with a user name or password, a port, a query or any other host is null,
// so a credential in a remote is never put on a command line.
function pinnedRepo(remote) {
  if (typeof remote !== 'string') return null;
  const text = remote.trim();
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(text);
  if (!m) return null;
  const [, owner, name] = m;
  // A name still ending in .git (an origin like o/r.git.git) is refused: prListArgs reads it back
  // as o/r and would refuse it with a less clear reason.
  if (!OWNER_RE.test(owner) || owner.includes('--') || !NAME_RE.test(name) || name === '.' || name === '..'
    || /\.git$/i.test(name)) return null;
  return `github.com/${owner}/${name}`;
}

function ghEnv(env) {
  const out = gitHardening.gitEnv(env);
  for (const k of Object.keys(env || {})) if (GH_ENV_KEEP.has(k.toUpperCase())) out[k] = env[k];
  return Object.assign(out, GH_SETTINGS);
}

// `gh pr list` for one pinned repository. --repo comes before the rest, and the value is checked
// again here, so a caller can't pass a folder's guess or an option.
function argsRefused(why) {
  return Object.assign(new TypeError(why), { code: 'gh-args-refused', stderrExcerpt: why });
}
function prListArgs(repo, limit, fields) {
  if (typeof repo !== 'string' || pinnedRepo(`https://${repo}`) !== repo) throw argsRefused('gh pr list needs a pinned github.com/OWNER/NAME');
  if (!Number.isInteger(limit) || limit <= 0) throw argsRefused('gh pr list needs a positive limit');
  if (typeof fields !== 'string' || !/^[A-Za-z]+(?:,[A-Za-z]+)*$/.test(fields)) throw argsRefused('gh pr list needs a field list');
  return ['pr', 'list', '--repo', repo, '--state', 'all', '--limit', String(limit), '--json', fields];
}

// Read at each run: the temp folder can change while Mako runs.
function prListCwd() { return os.tmpdir(); }

module.exports = { GH_SETTINGS, prListCwd, ghEnv, pinnedRepo, prListArgs };
