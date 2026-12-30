'use strict';
// Run: node app/gh-hardening.test.js
// Issue #731: the agent list's `gh pr list` is pinned to one github.com repository and runs with a
// hardened environment. The last tests run the real gh, when it is installed: signed out it fails
// before any network call (so the agent list's no-gh path runs), and, with MAKO_GH_LIVE=1 and a
// sign-in, it reads this repository's PRs through the same arguments and environment.

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const gh = require('./gh-hardening');
const helpers = require('./helper-programs');

const SKIPPED = Symbol('skipped');
const skip = (t, why) => { t.skip(why); return SKIPPED; };
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      // A skipped test (gh not installed, or the live run not asked for) is not counted as passed.
      if (await run(context) !== SKIPPED) passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`gh-hardening: ${passed} passed, ${failed} failed\n`));

const FIELDS = 'number,title,state,isDraft,headRefName,headRefOid,isCrossRepository,labels';

test('pinnedRepo names github.com/OWNER/NAME for every usual GitHub origin', () => {
  for (const url of ['https://github.com/ABlueAI/AgentCommandCenter', 'https://github.com/ABlueAI/AgentCommandCenter.git',
    'https://github.com/ABlueAI/AgentCommandCenter/', 'https://GitHub.com/ABlueAI/AgentCommandCenter.git',
    'git@github.com:ABlueAI/AgentCommandCenter.git', 'ssh://git@github.com/ABlueAI/AgentCommandCenter.git',
    '  https://github.com/ABlueAI/AgentCommandCenter\n']) {
    assert.equal(gh.pinnedRepo(url), 'github.com/ABlueAI/AgentCommandCenter', url);
  }
  assert.equal(gh.pinnedRepo('https://github.com/a-b/c.d_e-f'), 'github.com/a-b/c.d_e-f');
  assert.equal(gh.pinnedRepo('https://github.com/o/r.github.io'), 'github.com/o/r.github.io');
});

test('pinnedRepo refuses anything that is not a plain github.com repository', () => {
  for (const url of ['', null, undefined, 42, 'https://gitlab.com/o/r', 'https://github.com.example.invalid/o/r',
    'https://example.invalid/github.com/o/r', 'https://user:token@github.com/o/r', 'https://token@github.com/o/r',
    'https://github.com:443/o/r', 'http://github.com/o/r', 'https://github.com/o/r/extra', 'https://github.com/o/r?x=1',
    'https://github.com/o/r#x', 'https://github.com/o', 'https://github.com/-o/r', 'https://github.com/o-/r',
    'https://github.com/o--p/r', 'https://github.com/o/..', 'https://github.com/o/.', 'https://github.com/o/r r',
    `https://github.com/${'o'.repeat(40)}/r`, 'git@github.com:o/r\nhttps://github.com/x/y', 'C:\\repos\\r', 'file:///c/r',
    'ext::sh -c touch% /tmp/x', 'https://github.com/o/r\u202e', 'https://github.com/o/r.git.git']) {
    assert.equal(gh.pinnedRepo(url), null, JSON.stringify(url));
  }
});

test('prListArgs pins the repository and refuses a value that is not pinned', () => {
  assert.deepEqual(gh.prListArgs('github.com/o/r', 1000, FIELDS),
    ['pr', 'list', '--repo', 'github.com/o/r', '--state', 'all', '--limit', '1000', '--json', FIELDS]);
  for (const repo of ['o/r', '--repo=x/y', 'github.com/o/r --web', 'example.invalid/o/r', '', null]) {
    assert.throws(() => gh.prListArgs(repo, 1000, FIELDS), (e) => e instanceof TypeError && e.code === 'gh-args-refused'
      && /pinned github\.com/.test(e.stderrExcerpt), JSON.stringify(repo));
  }
  assert.throws(() => gh.prListArgs('github.com/o/r', 0, FIELDS), TypeError);
  assert.throws(() => gh.prListArgs('github.com/o/r', 1000, '--web'), TypeError);
});

test('ghEnv keeps what gh needs and nothing else from main', () => {
  const env = gh.ghEnv({
    PATH: '/bin', APPDATA: 'D:\\appdata', GH_TOKEN: 't1', github_token: 't2', GH_CONFIG_DIR: '/cfg',
    https_proxy: 'http://proxy:1', NO_PROXY: 'localhost', SSL_CERT_FILE: '/ca.pem',
    HTTP_PROXY: 'http://proxy:2', ALL_PROXY: 'socks5://proxy:3', SSL_CERT_DIR: '/certs', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus',
    GH_REPO: 'evil/repo', GH_HOST: 'example.invalid', gh_host: 'example.invalid', GH_ENTERPRISE_TOKEN: 'e', GH_DEBUG: 'api', GH_PAGER: 'sh -c x',
    PAGER: 'x', BROWSER: 'x', GH_BROWSER: 'x', EDITOR: 'x', GIT_DIR: '/x', GIT_CONFIG_GLOBAL: '/x', GIT_SSH_COMMAND: 'x',
    NODE_OPTIONS: '--require x', ANTHROPIC_API_KEY: 'k', ELECTRON_RUN_AS_NODE: '1',
  });
  for (const [k, v] of [['PATH', '/bin'], ['APPDATA', 'D:\\appdata'], ['GH_TOKEN', 't1'], ['github_token', 't2'],
    ['GH_CONFIG_DIR', '/cfg'], ['https_proxy', 'http://proxy:1'], ['NO_PROXY', 'localhost'], ['SSL_CERT_FILE', '/ca.pem'],
    ['HTTP_PROXY', 'http://proxy:2'], ['ALL_PROXY', 'socks5://proxy:3'], ['SSL_CERT_DIR', '/certs'], ['DBUS_SESSION_BUS_ADDRESS', 'unix:path=/bus']]) {
    assert.equal(env[k], v, k);
  }
  for (const k of ['GH_REPO', 'gh_host', 'GH_ENTERPRISE_TOKEN', 'GH_DEBUG', 'GH_PAGER', 'PAGER', 'BROWSER', 'GH_BROWSER', 'EDITOR',
    'GIT_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_SSH_COMMAND', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY', 'ELECTRON_RUN_AS_NODE']) {
    assert.equal(k in env, false, k);
  }
  // GH_HOST is never passed: set, gh skips its own sign-in check (gh 2.89, tried 2026-12-23).
  assert.equal('GH_HOST' in env, false);
  assert.equal(gh.ghEnv({ GITHUB_TOKEN: 't3' }).GITHUB_TOKEN, 't3');
  for (const [k, v] of Object.entries(gh.GH_SETTINGS)) assert.equal(env[k], v, k);
  // git-hardening's settings come with it, for any git gh might run.
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'none');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  const keys = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => env[`GIT_CONFIG_KEY_${i}`]);
  assert.ok(keys.includes('core.fsmonitor') && keys.includes('core.hooksPath') && keys.includes('protocol.allow'), keys.join(','));
});

test('prListCwd is the temp folder, read at each call', () => {
  assert.equal(gh.prListCwd(), os.tmpdir());
});

// The real gh, or the reason it is missing. Only "not found" skips; any other refusal fails the test.
function realGh() {
  try { return { file: helpers.path('gh') }; } catch (error) {
    if (error.code === 'gh-not-found') return { missing: error.code };
    throw error;
  }
}
function runGh(file, args, env) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: gh.prListCwd(), env, windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
}

test('signed out, the real gh fails with the hardened arguments and environment (the no-gh path runs)', async (t) => {
  const { file, missing } = realGh();
  if (!file) return skip(t, `gh is not installed (${missing})`);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-gh-signed-out-'));
  try {
    // No token variable and an empty config folder: gh has no sign-in, as on Blue's laptop.
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GH_|GITHUB_)/i.test(k)));
    const env = gh.ghEnv({ ...base, GH_CONFIG_DIR: empty });
    const res = await runGh(file, gh.prListArgs('github.com/ABlueAI/AgentCommandCenter', 1, FIELDS), env);
    assert.ok(res.error, 'gh fails with no sign-in');
    assert.equal(res.stdout, '');
    // gh's own sign-in check, before any network call.
    assert.match(res.stderr, /gh auth login/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('signed in, the real gh reads PRs through the pinned arguments (MAKO_GH_LIVE=1 only)', async (t) => {
  const { file } = realGh();
  if (!file || process.env.MAKO_GH_LIVE !== '1') return skip(t, 'set MAKO_GH_LIVE=1 with gh signed in to run this');
  const res = await runGh(file, gh.prListArgs('github.com/ABlueAI/AgentCommandCenter', 5, FIELDS), gh.ghEnv(process.env));
  assert.equal(res.error, null, res.stderr);
  const list = JSON.parse(res.stdout);
  assert.ok(Array.isArray(list) && list.length === 5 && list.every((p) => Number.isInteger(p.number) && /^[0-9a-f]{40}$/.test(p.headRefOid)));
});
