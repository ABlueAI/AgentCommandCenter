'use strict';
// Run: node app/git-hardening.test.js
// Issue #366: review-diff's git runs start no program that the worktree's own config, attributes
// or hooks name, and pass no token from main's environment. The last test plants every such program
// in a real repository, shows plain git runs them, then runs the real review-diff handler.

const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { promisify } = require('node:util');
const vm = require('node:vm');
const gitHardening = require('./git-hardening');
const { validBranchName } = require('./task-name');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`git-hardening: ${passed} passed, ${failed} failed\n`));

const exec = promisify(execFile);
const configOf = (env) => new Map(Array.from({ length: Number(env.GIT_CONFIG_COUNT) },
  (_, i) => [env['GIT_CONFIG_KEY_' + i], env['GIT_CONFIG_VALUE_' + i]]));

test('gitEnv keeps only what git needs and drops tokens, keys and GIT_* redirections', () => {
  const env = gitHardening.gitEnv({
    Path: 'C:\\bin', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\fixture', TEMP: 'C:\\tmp',
    GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', OPENAI_API_KEY: 'secret',
    GIT_DIR: 'C:\\elsewhere', GIT_WORK_TREE: 'C:\\elsewhere', GIT_CONFIG_PARAMETERS: "'core.pager'='x'",
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'run-me', GIT_EXTERNAL_DIFF: 'x',
  });
  assert.equal(env.Path, 'C:\\bin');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.USERPROFILE, 'C:\\Users\\fixture');
  assert.equal(env.TEMP, 'C:\\tmp');
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GIT_DIR', 'GIT_WORK_TREE',
    'GIT_CONFIG_PARAMETERS', 'GIT_EXTERNAL_DIFF']) assert.equal(env[name], undefined, name + ' is dropped');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0');
  assert.equal(env.GIT_NO_LAZY_FETCH, '1');
  const config = configOf(env);
  assert.equal(config.get('core.fsmonitor'), 'false', 'the inherited fsmonitor value is replaced, not kept');
  assert.equal(config.get('core.hooksPath'), os.devNull);
  assert.equal(config.get('protocol.allow'), 'never');
  assert.equal(config.size, 3);
});

test('configOverrides empties every filter and diff driver command and nothing else', () => {
  const listing = [
    'user.name', 'filter.lfs.clean', 'filter.lfs.smudge', 'filter.lfs.process', 'filter.lfs.required',
    'Filter.Mixed.Case.CLEAN', 'filter.a=b.c.clean', 'diff.word.textconv', 'diff.tool.command', 'diff.external',
    'diff.renames', 'diff.word.binary', 'core.fsmonitor', 'core.editor', 'filter.noSub', 'diff.external',
    'remote.origin.url\nhttps://example.invalid/repo.git', '',
  ].join('\0');
  assert.deepEqual(gitHardening.configOverrides(listing), [
    ['filter.lfs.clean', ''], ['filter.lfs.smudge', ''], ['filter.lfs.process', ''], ['filter.lfs.required', 'false'],
    ['Filter.Mixed.Case.CLEAN', ''], ['filter.a=b.c.clean', ''], ['diff.word.textconv', ''], ['diff.tool.command', ''],
    ['diff.external', ''], ['core.fsmonitor', 'false'],
  ]);
  assert.deepEqual(gitHardening.configOverrides(''), []);
  assert.throws(() => gitHardening.configOverrides(undefined), TypeError, 'a failed read is never "nothing to override"');
});

test('worktreeGitEnv puts the overrides after the base config, numbered from zero', () => {
  const env = gitHardening.worktreeGitEnv({ PATH: '/bin' }, 'filter.x.clean\0');
  assert.equal(env.GIT_CONFIG_COUNT, '4');
  assert.equal(env.GIT_CONFIG_KEY_3, 'filter.x.clean');
  assert.equal(env.GIT_CONFIG_VALUE_3, '');
  assert.equal(env.PATH, '/bin');
});

function loadReviewDiff(dependencies) {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = main.indexOf("ipcMain.handle('review-diff', async");
  assert.notEqual(start, -1, 'review-diff is registered in main');
  const end = main.indexOf('\n});', start);
  let handler;
  vm.runInNewContext(main.slice(start, end + 4), {
    fs, path, ipcMain: { handle: (name, fn) => { handler = fn; } }, ...dependencies,
  });
  return handler;
}

test('review-diff starts none of the programs a planted worktree names; plain git starts them', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hardening-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const markers = path.join(root, 'markers');
  fs.mkdirSync(markers);
  // Git runs these through its own sh; forward slashes keep the path one word there.
  const mark = (name) => `echo ran > '${path.join(markers, name).split(path.sep).join('/')}'`;
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' }).toString();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');
  fs.writeFileSync(path.join(repo, '.gitattributes'), 'a.txt filter=evil diff=evil\nb.txt filter=a=b.c\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-q', '-m', 'Fixture');
  // Planted after the commit, as an agent in the worktree could.
  git('config', 'filter.evil.clean', `${mark('clean')}; cat`);
  git('config', 'filter.evil.smudge', `${mark('smudge')}; cat`);
  git('config', 'filter.evil.required', 'true');
  git('config', 'filter.a=b.c.clean', `${mark('clean-odd-name')}; cat`);
  git('config', 'diff.evil.textconv', `${mark('textconv')}; cat`);
  git('config', 'diff.external', `${mark('external')}; true`);
  git('config', 'core.fsmonitor', `${mark('fsmonitor')}; false`);
  const hook = path.join(repo, '.git', 'hooks', 'post-index-change');
  fs.writeFileSync(hook, `#!/bin/sh\n${mark('hook')}\n`);
  fs.chmodSync(hook, 0o755);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one changed\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'two changed\n');
  const planted = () => fs.readdirSync(markers).sort();

  // The fixture is armed: plain git runs the filters, the external diff and the textconv.
  git('diff', 'main', '--');
  git('diff', '--no-ext-diff', 'main', '--');
  const armed = planted();
  for (const name of ['clean', 'clean-odd-name', 'external', 'textconv']) {
    assert.ok(armed.includes(name), `plain git runs the planted ${name} (ran: ${armed.join(', ')})`);
  }
  for (const name of armed) fs.rmSync(path.join(markers, name));

  const refusals = [];
  const reviewDiff = loadReviewDiff({
    gitHardening,
    process: { env: { ...process.env, GH_TOKEN: 'fixture-secret' } },
    launcherGate: { assess: () => ({ ok: true }) },
    isLaunchRequest: (req, fields) => Object.keys(req).every((key) => fields.includes(key)),
    validBranchName,
    launcherAuthorizer: { authorize: () => ({ ok: true, dir: repo }) },
    runHelper: async (name, args, options) => (await exec(name, args, options)).stdout,
    refuseLaunch: (launcher, reason, detail) => { refusals.push([launcher, reason, detail]); return { ok: false, error: reason }; },
    helperError: (error) => String(error.code),
  });
  const result = await reviewDiff({}, { worktree: repo });
  assert.deepEqual(refusals, []);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.files, 2);
  const saved = fs.readFileSync(path.join(repo, '.agent-review.diff'), 'utf8');
  assert.match(saved, /^\+one changed$/m, 'the diff shows the raw change, with no driver applied');
  assert.match(saved, /^\+two changed$/m);
  assert.deepEqual(planted(), [], 'no planted program ran');
});
