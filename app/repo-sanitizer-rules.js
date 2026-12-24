'use strict';
// The public-repo gate's three rules and its text scan (S41, issue #172), moved out of
// repo-sanitizer.test.js unchanged so another test can run them on text that isn't a tracked file
// as such (S93's base64 fixture, issue #854). repo-sanitizer.test.js documents the rules and tests
// them. Like that file, this one must not hold anything that matches its own rules.

// ---- Rule 1: home-folder paths -------------------------------------------------------------

// Forms matched, case-insensitive: X:\Users\<user>, X:/Users/<user>, X:\\Users\\<user> (inside
// JS or JSON strings), \Users\<user> (a HOMEPATH value), /c/Users/<user> (Git Bash),
// /mnt/c/Users/<user> (WSL), file:///C:/Users/<user>, /home/<user> and /Users/<user> (macOS).
// A separator may be any run of backslashes, so a path escaped twice (a regex inside a JS
// string) is caught too. The prefix must not come
// right after a host name or another path segment, so an API URL ending in users/<login> is not a
// home path.
const SEP = '(?:\\\\+|/)';
const HOME_PATH = new RegExp(
  '(' +
    '(?<![A-Za-z0-9])[A-Za-z]:' + // a drive letter
    '|(?<![A-Za-z0-9._~%/:\\\\-])(?:/mnt)?/[A-Za-z](?=/users/)' + // Git Bash /c/Users, WSL /mnt/c/Users
    '|(?<![A-Za-z0-9._~%/:\\\\-])' + // nothing: \Users\<user>, /home/<user>, /Users/<user>
  ')' +
  '(' + SEP + '(?:users|home)' + SEP + ')' +
  "(<[^>\\s]{1,40}>|[\\p{L}\\p{M}\\p{N}._$%{}-]+(?:'+[\\p{L}\\p{M}]+)?)",
  'giu');

// Names that are not a real person's: each with the reason it is safe.
const PLACEHOLDER_NAMES = {
  blue: 'the public handle the tests use as a fake name (an assumption, named in the PR TLDR)',
  example: 'fake name in tests',
  someone: 'fake name in tests',
  x: 'fake name in tests',
  real: 'fake name in tests ("a real path" fixture)',
  acceptance: 'fake name in tests',
  "o'neil": 'fake name in tests (quote-escaping fixture)',
  web_user: 'fake name in tests',
  sampleuser: 'the made-up name S41 switched the old test values to',
  user: 'generic placeholder',
  '<user>': 'generic placeholder in docs',
  you: 'generic placeholder',
  public: 'Windows shared profile, not a person',
  default: 'Windows default profile, not a person',
  runneradmin: 'the GitHub Actions Windows runner account',
};

function isPlaceholderName(name) {
  // A PowerShell single-quoted string doubles the quote (O''Neil).
  const key = name.toLowerCase().replace(/'+/g, "'");
  return Object.prototype.hasOwnProperty.call(PLACEHOLDER_NAMES, key);
}

// ---- Rule 2: email addresses ---------------------------------------------------------------

const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9-])/g;

// Domains that never belong to a person or business. A subdomain of one counts too.
const SAFE_EMAIL_DOMAINS = {
  'example.com': 'reserved for documentation (RFC 2606)',
  'example.org': 'reserved for documentation (RFC 2606)',
  'example.net': 'reserved for documentation (RFC 2606)',
  'users.noreply.github.com': "GitHub's no-reply commit addresses",
  'github.com': 'git@github.com remotes',
  'evil.com': 'the attacker host in URL-policy tests (https://example.com@evil.com/)',
};
// Reserved top-level names (RFC 2606): any *.example and *.invalid address is fake.
const SAFE_EMAIL_TLDS = ['example', 'invalid'];

function isSafeEmailDomain(domain) {
  const d = domain.toLowerCase();
  if (SAFE_EMAIL_TLDS.some((t) => d === t || d.endsWith('.' + t))) return true;
  return Object.keys(SAFE_EMAIL_DOMAINS).some((s) => d === s || d.endsWith('.' + s));
}

// ---- Rule 3: secret backstop (small on purpose) ---------------------------------------------

const DASH5 = '-'.repeat(5);
const SECRET_RULES = [
  ['private-key header', new RegExp(DASH5 + 'BEGIN [A-Z0-9 ]*PRIVATE KEY' + DASH5)],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9_]{36,}/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{22,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
];

// ---- Scanning ------------------------------------------------------------------------------

// Returns { home: [{ line, masked }], email: [{ line }], secret: [{ line, rule }] }.
// `home` holds only names that aren't placeholders.
function scanText(text) {
  const out = { home: [], email: [], secret: [] };
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(HOME_PATH)) {
      if (isPlaceholderName(m[3])) continue;
      out.home.push({ line: i + 1, masked: m[1] + m[2] + '<masked>' });
    }
    for (const m of ln.matchAll(EMAIL)) {
      if (!isSafeEmailDomain(m[1])) out.email.push({ line: i + 1 });
    }
    for (const [rule, re] of SECRET_RULES) {
      if (re.test(ln)) out.secret.push({ line: i + 1, rule });
    }
  });
  return out;
}

module.exports = { HOME_PATH, PLACEHOLDER_NAMES, isPlaceholderName, EMAIL, SAFE_EMAIL_DOMAINS, isSafeEmailDomain, DASH5, SECRET_RULES, scanText };
