'use strict';
// Run: node app/e2e-real-claude-mode.test.js
//
// S74, issue #1154: the parts of app/e2e/real-claude-mode.js that need no window and no Claude Code: the
// environment the pane gets (no real login or address may reach it), the pin, and its workflow.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-mode.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

process.stdout.write('\nthe pane\'s environment\n');
const env = e2e.claudeEnv({
  Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', anthropic_base_url: 'https://real', CLAUDE_CODE_OAUTH_TOKEN: 'real', CLAUDECODE: 'real',
  HTTPS_PROXY: 'http://real', no_proxy: 'real', GH_TOKEN: 'real', AWS_PROFILE: 'real', OPENAI_API_KEY: 'real', my_password: 'real', GH_PAT: 'real', DB_PASS: 'real', SOMEAPIKEY: 'real', KEEP: 'kept',
}, 'http://127.0.0.1:1', 'C:\\pinned');
assert(!Object.values(env).some((v) => /real/.test(v)), 'no Claude login or address, no proxy, and nothing named as a key, is passed on, whatever its spelling');
assert(env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:1' && env.ANTHROPIC_AUTH_TOKEN === 'made-up-login', 'only the made-up ones');
assert(Object.keys(env).filter((k) => /^path$/i.test(k)).length === 1 && env.PATH === `C:\\pinned${path.delimiter}C:\\old`, 'the pinned Claude Code comes first on the one PATH');
assert(env.DISABLE_AUTOUPDATER === '1' && env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '1', 'and it neither updates itself nor calls anything else');
assert(env.KEEP === 'kept', 'everything else is left as it was');

process.stdout.write('\nthe pin\n');
const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
  && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');

process.stdout.write('\nits workflow\n');
const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-mode.yml'), 'utf8');
assert(/npm ci --ignore-scripts/.test(workflow) && /node e2e\/real-claude-mode\.js/.test(workflow), 'installs it with no install script run, and runs the check');
assert(!/\bsecrets\b\s*[.[]/.test(workflow), 'uses no secret');
assert((workflow.match(/^\s*permissions:/gm) || []).length === 1 && /^permissions:\r?\n  contents: read\r?\n\r?\n/m.test(workflow), 'and can only read: one permissions block, with one line in it');

process.stdout.write(`\ne2e-real-claude-mode: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
